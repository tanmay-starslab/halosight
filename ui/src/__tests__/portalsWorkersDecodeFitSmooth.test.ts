import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
// @ts-expect-error -- plain JS shared portal module
import * as fit from '../../../portals/shared/js/fit.js';
// @ts-expect-error -- plain JS portal module
import { smoothCube } from '../../../portals/cgm/js/vizdata.js';

const REPO_ROOT = resolve(process.cwd(), '..');

const SCRIPT_OPEN = `${String.fromCharCode(60)}script>`;
const SCRIPT_CLOSE = `${String.fromCharCode(60)}/script>`;
const SCRIPT_TAG_PAYLOAD = `${SCRIPT_OPEN}alert(1)${SCRIPT_CLOSE}`;

const savedSelf = Object.getOwnPropertyDescriptor(globalThis, 'self');
const savedDecodeMock = Object.getOwnPropertyDescriptor(globalThis, '__TEST_DECODE_MOCK__');
const savedFitMock = Object.getOwnPropertyDescriptor(globalThis, '__TEST_FIT_MOCK__');
const savedSmoothMock = Object.getOwnPropertyDescriptor(globalThis, '__TEST_SMOOTH_MOCK__');

function restoreDescriptor(name: string, desc: PropertyDescriptor | undefined) {
  if (desc === undefined) delete (globalThis as Record<string, unknown>)[name];
  else Object.defineProperty(globalThis, name, desc);
}

afterEach(() => {
  restoreDescriptor('self', savedSelf);
  restoreDescriptor('__TEST_DECODE_MOCK__', savedDecodeMock);
  restoreDescriptor('__TEST_FIT_MOCK__', savedFitMock);
  restoreDescriptor('__TEST_SMOOTH_MOCK__', savedSmoothMock);
});

interface PostedMessage {
  msg: Record<string, unknown>;
  transfer: unknown[];
}

function installFakeSelf(
  onPost?: (msg: unknown, transfer?: unknown[]) => void,
) {
  const posted: PostedMessage[] = [];
  const fakeSelf: {
    onmessage: ((ev: unknown) => unknown) | null;
    postMessage: (msg: unknown, transfer?: unknown[]) => void;
  } = {
    onmessage: null,
    postMessage(msg: unknown, transfer?: unknown[]) {
      if (onPost) onPost(msg, transfer);
      posted.push({
        msg: msg as Record<string, unknown>,
        transfer: Array.isArray(transfer) ? transfer : [],
      });
    },
  };
  Object.defineProperty(globalThis, 'self', {
    value: fakeSelf,
    configurable: true,
    writable: true,
  });
  return { fakeSelf, posted };
}

function toDataUrl(source: string): string {
  return `data:text/javascript;base64,${Buffer.from(source, 'utf8').toString('base64')}`;
}

let moduleCounter = 0;

async function loadDecodeWorker(mockImpl: {
  decodeAtlas: (blobs: unknown[], n: number, kind: string) => Promise<unknown>;
}) {
  (globalThis as Record<string, unknown>).__TEST_DECODE_MOCK__ = mockImpl;
  const mockUrl = toDataUrl(
    'export const decodeAtlas = (...args) => globalThis.__TEST_DECODE_MOCK__.decodeAtlas(...args);',
  );
  const src = readFileSync(resolve(REPO_ROOT, 'portals/shared/js/decode_worker.js'), 'utf8')
    .replace('./vizload.js?v=20261124c', mockUrl);
  const url = toDataUrl(`${src}\n// instance ${++moduleCounter}`);
  await import(url);
}

async function loadSmoothWorker(mockImpl?: {
  smoothCube: (...args: unknown[]) => unknown;
}) {
  const targetUrl = mockImpl
    ? (() => {
        (globalThis as Record<string, unknown>).__TEST_SMOOTH_MOCK__ = mockImpl;
        return toDataUrl(
          'export const smoothCube = (...args) => globalThis.__TEST_SMOOTH_MOCK__.smoothCube(...args);',
        );
      })()
    : new URL(`file://${resolve(REPO_ROOT, 'portals/cgm/js/vizdata.js')}`).href;
  const src = readFileSync(resolve(REPO_ROOT, 'portals/shared/js/smooth_worker.js'), 'utf8')
    .replace('./vizdata.js?v=20261124c', targetUrl);
  const url = toDataUrl(`${src}\n// instance ${++moduleCounter}`);
  await import(url);
}

async function loadFitWorker(mockImpl?: {
  fitPanel: (req: unknown) => unknown;
  cacheKey: (req: unknown) => string;
  FIT_PARAMS: Record<string, unknown>;
}) {
  const targetUrl = mockImpl
    ? (() => {
        (globalThis as Record<string, unknown>).__TEST_FIT_MOCK__ = mockImpl;
        return toDataUrl(
          [
            'export const fitPanel = (...args) => globalThis.__TEST_FIT_MOCK__.fitPanel(...args);',
            'export const cacheKey = (...args) => globalThis.__TEST_FIT_MOCK__.cacheKey(...args);',
            'export const FIT_PARAMS = new Proxy({}, { get: (_t, k) => globalThis.__TEST_FIT_MOCK__.FIT_PARAMS[k] });',
          ].join('\n'),
        );
      })()
    : new URL(`file://${resolve(REPO_ROOT, 'portals/shared/js/fit.js')}`).href;
  const src = readFileSync(resolve(REPO_ROOT, 'portals/shared/js/fitworker.js'), 'utf8')
    .replace('./fit.js?v=20261124c', targetUrl);
  const url = toDataUrl(`${src}\n// instance ${++moduleCounter}`);
  await import(url);
}

function makeBlobParts(byteSize = 16): Blob[] {
  const payload = new Uint8Array(byteSize).fill(7);
  return [
    new Blob([payload], { type: 'image/webp' }),
    new Blob([payload], { type: 'image/webp' }),
    new Blob([payload], { type: 'image/webp' }),
    new Blob([payload], { type: 'image/webp' }),
  ];
}

function makeValidFitReq(overrides: Record<string, unknown> = {}) {
  const atom = {
    lam0_A: 1215.67,
    f: 0.4164,
    gamma_s: 6.265e8,
    logN_max: 21,
    b_min: 2,
    damped: true,
  };
  const n = 201;
  const u0 = -100;
  const du = 1;
  const vGrid = Float64Array.from({ length: n }, (_, i) => u0 + i * du);
  const tau = fit.tauVoigt(atom, [{ v: 0, logN: 13.8, b: 20 }], vGrid);
  const lineFlux = Float64Array.from(tau, (t: number) => Math.exp(-t));
  const line = { u0, du, n, flux: lineFlux, box: 0 };
  const degraded = fit.degradeV(line, 20000, 30, 0, { seed: 42 });
  return {
    id: 'test_ray_1',
    ion: 'HI',
    R: 20000,
    snr: 30,
    seed: 42,
    paramsTag: 'unit',
    atom,
    line,
    vSys: 0,
    data: { v: degraded.v, flux: degraded.flux, sigma: degraded.sigma },
    seeds: [[1, 0, 13.7, 0.1, 22, 1, 0, 0, 0]],
    compKeys: ['v', 'dv', 'logN', 'dlogN', 'b', 'db', 'region', 'flag', 'EW'],
    regions: [[0, -40, 40]],
    ...overrides,
  };
}

const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe('portals/shared/js/decode_worker.js', () => {
  it('decodes valid gas and stars requests sequentially, transfers buffers, and slices subarray views', async () => {
    const order: string[] = [];
    const { fakeSelf, posted } = installFakeSelf();
    await loadDecodeWorker({
      async decodeAtlas(_blobs, n, kind) {
        order.push(`start:${kind}:${n}`);
        if (kind === 'gas') await flush(15);
        const bytes = (kind === 'stars' ? 4 : 1) * n * n * n;
        const backing = new Uint8Array(bytes + 8).fill(0xee);
        const raw = backing.subarray(4, 4 + bytes);
        for (let i = 0; i < raw.length; i++) raw[i] = (i + n) & 0xff;
        order.push(`end:${kind}:${n}`);
        return { raw, sha: 'a'.repeat(64) };
      },
    });

    const blobs = makeBlobParts(12);
    fakeSelf.onmessage!({ data: { id: 0, blobs, n: 2, kind: 'gas' } });
    fakeSelf.onmessage!({ data: { id: 'stars-job', blobs, n: 2, kind: 'stars' } });
    await flush(50);

    assert.deepEqual(order, ['start:gas:2', 'end:gas:2', 'start:stars:2', 'end:stars:2']);
    assert.equal(posted.length, 2);

    const gasMsg = posted[0];
    assert.equal(gasMsg.msg.id, 0);
    assert.equal(gasMsg.msg.sha, 'a'.repeat(64));
    assert.ok(gasMsg.msg.raw instanceof ArrayBuffer);
    assert.equal((gasMsg.msg.raw as ArrayBuffer).byteLength, 8);
    assert.equal(gasMsg.transfer.length, 1);
    assert.equal(gasMsg.transfer[0], gasMsg.msg.raw);
    assert.deepEqual(Array.from(new Uint8Array(gasMsg.msg.raw as ArrayBuffer)), [2, 3, 4, 5, 6, 7, 8, 9]);

    const starMsg = posted[1];
    assert.equal(starMsg.msg.id, 'stars-job');
    assert.ok(starMsg.msg.raw instanceof ArrayBuffer);
    assert.equal((starMsg.msg.raw as ArrayBuffer).byteLength, 32);
    assert.equal(starMsg.transfer[0], starMsg.msg.raw);
  });

  it('rejects malformed events, invalid ids/kinds/n/blobs, and oversized payloads without throwing', async () => {
    let calls = 0;
    const { fakeSelf, posted } = installFakeSelf();
    await loadDecodeWorker({
      async decodeAtlas() {
        calls++;
        return { raw: new Uint8Array(8), sha: 'b'.repeat(64) };
      },
    });

    const blobs = makeBlobParts(8);
    const badEvents: unknown[] = [
      null,
      undefined,
      { data: null },
      { data: 'raw-string' },
      { data: [1, 2, 3] },
      { get data() { throw new Error('boom getter'); } },
      { data: { id: 1, blobs, n: 2, kind: 'dust' } },
      { data: { id: 2, blobs, n: 0, kind: 'gas' } },
      { data: { id: 3, blobs, n: -4, kind: 'gas' } },
      { data: { id: 4, blobs, n: 1.5, kind: 'gas' } },
      { data: { id: 5, blobs, n: Number.NaN, kind: 'gas' } },
      { data: { id: 6, blobs, n: Number.POSITIVE_INFINITY, kind: 'gas' } },
      { data: { id: 7, blobs, n: 257, kind: 'gas' } },
      { data: { id: 8, blobs: blobs.slice(0, 3), n: 2, kind: 'gas' } },
      { data: { id: 9, blobs: [...blobs, blobs[0]], n: 2, kind: 'gas' } },
      { data: { id: 10, blobs: [null, blobs[1], blobs[2], blobs[3]], n: 2, kind: 'gas' } },
      { data: { id: 11, blobs: [{}, {}, {}, {}], n: 2, kind: 'gas' } },
      { data: { id: 12, blobs: [new Blob([]), blobs[1], blobs[2], blobs[3]], n: 2, kind: 'gas' } },
      { data: { id: 13, blobs: [new Uint8Array(4), blobs[1], blobs[2], blobs[3]], n: 2, kind: 'gas' } },
      {
        data: {
          id: 14,
          blobs: [
            { size: 65 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) },
            blobs[1],
            blobs[2],
            blobs[3],
          ],
          n: 2,
          kind: 'gas',
        },
      },
      {
        data: {
          id: 15,
          blobs: [
            { size: 40 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) },
            { size: 40 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) },
            { size: 40 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) },
            { size: 40 * 1024 * 1024, arrayBuffer: async () => new ArrayBuffer(0) },
          ],
          n: 2,
          kind: 'gas',
        },
      },
      { data: { id: Number.NaN, blobs: null, n: 2, kind: 'gas' } },
      { data: { id: Symbol('x'), blobs: null, n: 2, kind: 'gas' } },
      { data: { id: SCRIPT_TAG_PAYLOAD, blobs: null, n: 2, kind: 'gas' } },
      {
        data: {
          id: 'getter-preserve-id',
          get kind() {
            throw new Error('kind getter boom');
          },
          blobs,
          n: 2,
        },
      },
    ];

    for (const ev of badEvents) {
      fakeSelf.onmessage!(ev);
    }
    await flush(15);

    assert.equal(calls, 0);
    assert.equal(posted.length, badEvents.length);
    for (const entry of posted) {
      assert.equal(typeof entry.msg.error, 'string');
      assert.ok((entry.msg.error as string).length > 0);
      assert.equal(entry.transfer.length, 0);
    }
    assert.equal(posted[21].msg.id, null);
    assert.equal(posted[22].msg.id, null);
    assert.equal(posted[23].msg.id, SCRIPT_TAG_PAYLOAD);
    assert.equal(posted[24].msg.id, 'getter-preserve-id');
    assert.match(String(posted[24].msg.error), /kind getter boom/);
  });

  it('handles decodeAtlas failures, invalid outputs, queue backpressure, and postMessage transfer throws without poisoning the queue', async () => {
    let step = 0;
    const gate: { release: (() => void) | null } = { release: null };
    const { fakeSelf, posted } = installFakeSelf((msg, transfer) => {
      const m = msg as Record<string, unknown>;
      if (m.id === 'throw-transfer' && Array.isArray(transfer) && transfer.length > 0) {
        throw new Error('simulated transfer failure');
      }
    });
    await loadDecodeWorker({
      async decodeAtlas(_blobs, n, kind) {
        step++;
        if (step === 1) return { raw: new Uint8Array(8), sha: 'c'.repeat(64) }; // throw-transfer
        if (step === 2) throw new Error('webp corrupt');
        if (step === 3) return null;
        if (step === 4) return { raw: new ArrayBuffer(8), sha: 'd'.repeat(64) };
        if (step === 5) return { raw: new Uint8Array(7), sha: 'e'.repeat(64) };
        if (step === 6) return { raw: new Uint8Array(8), sha: '' };
        if (step === 7) {
          await new Promise<void>((r) => {
            gate.release = r;
          });
          return { raw: new Uint8Array((kind === 'stars' ? 4 : 1) * n * n * n), sha: 'f'.repeat(64) };
        }
        return { raw: new Uint8Array((kind === 'stars' ? 4 : 1) * n * n * n), sha: '1'.repeat(64) };
      },
    });

    const blobs = makeBlobParts(8);
    fakeSelf.onmessage!({ data: { id: 'throw-transfer', blobs, n: 2, kind: 'gas' } });
    fakeSelf.onmessage!({ data: { id: 'corrupt', blobs, n: 2, kind: 'gas' } });
    fakeSelf.onmessage!({ data: { id: 'null-res', blobs, n: 2, kind: 'gas' } });
    fakeSelf.onmessage!({ data: { id: 'bad-raw-type', blobs, n: 2, kind: 'gas' } });
    fakeSelf.onmessage!({ data: { id: 'bad-raw-len', blobs, n: 2, kind: 'gas' } });
    fakeSelf.onmessage!({ data: { id: 'bad-sha', blobs, n: 2, kind: 'gas' } });
    await flush(30);

    assert.equal(posted.find((p) => p.msg.id === 'throw-transfer')?.msg.error, 'postMessage failed: simulated transfer failure');
    assert.equal(posted.find((p) => p.msg.id === 'corrupt')?.msg.error, 'webp corrupt');
    assert.match(String(posted.find((p) => p.msg.id === 'null-res')?.msg.error), /invalid result/);
    assert.match(String(posted.find((p) => p.msg.id === 'bad-raw-type')?.msg.error), /invalid raw buffer/);
    assert.match(String(posted.find((p) => p.msg.id === 'bad-raw-len')?.msg.error), /length mismatch/);
    assert.match(String(posted.find((p) => p.msg.id === 'bad-sha')?.msg.error), /invalid sha/);

    // Verify queue full guard rejects the 65th concurrent request cleanly.
    const before = posted.length;
    for (let i = 0; i < 65; i++) {
      fakeSelf.onmessage!({ data: { id: `q-${i}`, blobs, n: 2, kind: 'gas' } });
    }
    await flush(10);
    const fullMsg = posted.slice(before).find((p) => p.msg.id === 'q-64');
    assert.ok(fullMsg && /queue full/.test(String(fullMsg.msg.error)));
    if (gate.release) gate.release();
    await flush(40);
    assert.equal(posted.slice(before).filter((p) => typeof p.msg.sha === 'string').length, 64);
  });
});

describe('portals/shared/js/smooth_worker.js', () => {
  it('matches smoothCube bit-for-bit deterministically for ch=1, ch=4, defaults, and subarray views', async () => {
    const { fakeSelf, posted } = installFakeSelf();
    await loadSmoothWorker();

    const n = 4;
    const q1 = Uint8Array.from({ length: n * n * n }, (_, i) => (i * 19 + 7) & 0xff);
    const q1Ref = smoothCube(q1.slice(), n, -4, 2, 2, 1);
    const q1Backing = new Uint8Array(q1.length + 10).fill(0xaa);
    q1Backing.set(q1, 5);
    const q1View = q1Backing.subarray(5, 5 + q1.length);

    fakeSelf.onmessage!({ data: { id: 1, q: q1View, n, vmin: -4, vmax: 2 } }); // default passes=2, ch=1
    assert.equal(posted.length, 1);
    assert.equal(posted[0].msg.id, 1);
    assert.ok(posted[0].msg.q instanceof Uint8Array);
    assert.deepEqual(Array.from(posted[0].msg.q as Uint8Array), Array.from(q1Ref));
    assert.equal(posted[0].transfer.length, 1);
    assert.equal(posted[0].transfer[0], (posted[0].msg.q as Uint8Array).buffer);

    const q4 = Uint8Array.from({ length: n * n * n * 4 }, (_, i) => (i * 13 + 3) & 0xff);
    const q4Ref = smoothCube(q4.slice(), n, -2, 3, 1, 4);
    fakeSelf.onmessage!({ data: { id: 'rgba', q: q4, n, vmin: -2, vmax: 3, passes: 1, ch: 4 } });
    assert.equal(posted.length, 2);
    assert.equal(posted[1].msg.id, 'rgba');
    assert.deepEqual(Array.from(posted[1].msg.q as Uint8Array), Array.from(q4Ref));

    // passes=0 matches smoothCube(..., 0, 1) deterministically.
    const q0 = Uint8Array.from({ length: n * n * n }, (_, i) => (i * 7) & 0xff);
    const q0Ref = smoothCube(q0.slice(), n, -3, 1, 0, 1);
    fakeSelf.onmessage!({ data: { id: 'zero-pass', q: q0, n, vmin: -3, vmax: 1, passes: 0, ch: 1 } });
    assert.deepEqual(Array.from(posted[2].msg.q as Uint8Array), Array.from(q0Ref));
  });

  it('rejects invalid payloads, bounds, spans, channels, and passes while safely returning valid q buffers', async () => {
    const { fakeSelf, posted } = installFakeSelf();
    await loadSmoothWorker();

    const q8 = new Uint8Array(8).fill(42);
    const q9 = new Uint8Array(9).fill(42);
    const bigBacking = new Uint8Array(64).fill(0xbb);
    bigBacking.set(q9, 10);
    const q9View = bigBacking.subarray(10, 19);
    const sab = typeof SharedArrayBuffer !== 'undefined' ? new Uint8Array(new SharedArrayBuffer(8)) : null;

    const cases: Array<{ ev: unknown; expectQBack: boolean; expectId: unknown; expectQLen?: number }> = [
      { ev: null, expectQBack: false, expectId: null },
      { ev: { data: null }, expectQBack: false, expectId: null },
      { ev: { data: 'bad' }, expectQBack: false, expectId: null },
      { ev: { data: { id: 1, q: null, n: 2, vmin: 0, vmax: 1 } }, expectQBack: false, expectId: 1 },
      { ev: { data: { id: 2, q: new Int8Array(8), n: 2, vmin: 0, vmax: 1 } }, expectQBack: false, expectId: 2 },
      { ev: { data: { id: 3, q: q8.slice(), n: 1, vmin: 0, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 3 },
      { ev: { data: { id: 4, q: q8.slice(), n: 0, vmin: 0, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 4 },
      { ev: { data: { id: 5, q: q8.slice(), n: -2, vmin: 0, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 5 },
      { ev: { data: { id: 6, q: q8.slice(), n: 257, vmin: 0, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 6 },
      { ev: { data: { id: 7, q: q8.slice(), n: Number.NaN, vmin: 0, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 7 },
      { ev: { data: { id: 8, q: q8.slice(), n: 2, vmin: 0, vmax: 1, passes: 1, ch: 0 } }, expectQBack: true, expectId: 8 },
      { ev: { data: { id: 9, q: q8.slice(), n: 2, vmin: 0, vmax: 1, passes: 1, ch: 5 } }, expectQBack: true, expectId: 9 },
      { ev: { data: { id: 10, q: q9View, n: 2, vmin: 0, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 10, expectQLen: 9 },
      { ev: { data: { id: 11, q: q8.slice(), n: 2, vmin: 2, vmax: 2, passes: 1, ch: 1 } }, expectQBack: true, expectId: 11 },
      { ev: { data: { id: 12, q: q8.slice(), n: 2, vmin: 3, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 12 },
      { ev: { data: { id: 13, q: q8.slice(), n: 2, vmin: Number.NaN, vmax: 1, passes: 1, ch: 1 } }, expectQBack: true, expectId: 13 },
      { ev: { data: { id: 14, q: q8.slice(), n: 2, vmin: -1e308, vmax: 1e308, passes: 1, ch: 1 } }, expectQBack: true, expectId: 14 },
      { ev: { data: { id: 15, q: q8.slice(), n: 2, vmin: -50, vmax: 10, passes: 1, ch: 1 } }, expectQBack: true, expectId: 15 },
      { ev: { data: { id: 16, q: q8.slice(), n: 2, vmin: 0, vmax: 1, passes: -1, ch: 1 } }, expectQBack: true, expectId: 16 },
      { ev: { data: { id: 17, q: q8.slice(), n: 2, vmin: 0, vmax: 1, passes: 1.5, ch: 1 } }, expectQBack: true, expectId: 17 },
      { ev: { data: { id: 18, q: q8.slice(), n: 2, vmin: 0, vmax: 1, passes: 17, ch: 1 } }, expectQBack: true, expectId: 18 },
      { ev: { data: { id: 'denorm-span', q: q8.slice(), n: 2, vmin: 0, vmax: 1e-320, passes: 1, ch: 1 } }, expectQBack: true, expectId: 'denorm-span' },
      {
        ev: {
          data: {
            id: 'getter-preserve-q',
            q: q8.slice(),
            get n() {
              throw new Error('n getter boom');
            },
            vmin: 0,
            vmax: 1,
          },
        },
        expectQBack: true,
        expectId: 'getter-preserve-q',
      },
      { ev: { data: { id: Number.POSITIVE_INFINITY, q: null, n: 2, vmin: 0, vmax: 1 } }, expectQBack: false, expectId: null },
    ];
    if (sab) {
      cases.push({ ev: { data: { id: 19, q: sab, n: 2, vmin: 0, vmax: 1 } }, expectQBack: false, expectId: 19 });
    }

    for (const c of cases) fakeSelf.onmessage!(c.ev);

    assert.equal(posted.length, cases.length);
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const p = posted[i];
      assert.equal(p.msg.id, c.expectId);
      assert.equal(typeof p.msg.error, 'string');
      if (c.expectQBack) {
        assert.ok(p.msg.q instanceof Uint8Array);
        assert.equal(p.transfer.length, 1);
        assert.equal(p.transfer[0], (p.msg.q as Uint8Array).buffer);
        if (c.expectQLen !== undefined) {
          assert.equal((p.msg.q as Uint8Array).byteLength, c.expectQLen);
          assert.equal((p.transfer[0] as ArrayBuffer).byteLength, c.expectQLen);
        }
      } else {
        assert.equal(p.transfer.length, 0);
      }
    }
  });

  it('recovers when smoothCube throws, returns wrong type/length, or postMessage fails transfer', async () => {
    let mode = 'throw';
    const { fakeSelf, posted } = installFakeSelf((msg, transfer) => {
      const m = msg as Record<string, unknown>;
      if (m.id === 'post-fail' && !m.error && Array.isArray(transfer) && transfer.length > 0) {
        throw new Error('transfer exploded');
      }
    });
    await loadSmoothWorker({
      smoothCube(q: unknown) {
        if (mode === 'throw') throw new Error('smooth failed');
        if (mode === 'bad-type') return new Float32Array(8);
        if (mode === 'bad-len') return new Uint8Array(4);
        return new Uint8Array((q as Uint8Array).slice());
      },
    });

    const q = new Uint8Array(8).fill(9);
    fakeSelf.onmessage!({ data: { id: 'e1', q: q.slice(), n: 2, vmin: 0, vmax: 1, passes: 1, ch: 1 } });
    mode = 'bad-type';
    fakeSelf.onmessage!({ data: { id: 'e2', q: q.slice(), n: 2, vmin: 0, vmax: 1, passes: 1, ch: 1 } });
    mode = 'bad-len';
    fakeSelf.onmessage!({ data: { id: 'e3', q: q.slice(), n: 2, vmin: 0, vmax: 1, passes: 1, ch: 1 } });
    mode = 'ok';
    fakeSelf.onmessage!({ data: { id: 'post-fail', q: q.slice(), n: 2, vmin: 0, vmax: 1, passes: 1, ch: 1 } });

    assert.equal(posted[0].msg.error, 'smooth failed');
    assert.ok(posted[0].msg.q instanceof Uint8Array);
    assert.match(String(posted[1].msg.error), /invalid buffer/);
    assert.match(String(posted[2].msg.error), /length mismatch/);
    assert.match(String(posted[3].msg.error), /postMessage failed: transfer exploded/);
    assert.ok(posted[3].msg.q instanceof Uint8Array);
  });
});

describe('portals/shared/js/fitworker.js', () => {
  it('matches fitPanel deterministically, serves LRU cache hits with fresh transferred arrays, and emits compact story-result', async () => {
    const { fakeSelf, posted } = installFakeSelf();
    await loadFitWorker();

    const req = makeValidFitReq();
    const expected = fit.fitPanel(req);
    assert.equal(expected.status, 'ok');

    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 1, req } });
    await flush(30);

    assert.equal(posted.length, 1);
    const first = posted[0];
    assert.equal(first.msg.type, 'result');
    assert.equal(first.msg.reqId, 1);
    assert.equal(first.msg.cached, false);
    const r1 = first.msg.result as Record<string, unknown>;
    assert.deepEqual(r1.comps, expected.comps);
    assert.deepEqual(r1.windows, expected.windows);
    assert.deepEqual(Array.from(r1.model as Float32Array), Array.from(expected.model as Float32Array));
    const buffers = first.transfer as ArrayBuffer[];
    const uniqueBuffers = new Set(buffers);
    assert.equal(uniqueBuffers.size, buffers.length);

    // Repeat request hits cache immediately with distinct buffer copies.
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 2, req } });
    assert.equal(posted.length, 2);
    const second = posted[1];
    assert.equal(second.msg.type, 'result');
    assert.equal(second.msg.reqId, 2);
    assert.equal(second.msg.cached, true);
    const r2 = second.msg.result as Record<string, unknown>;
    assert.notEqual((r2.model as Float32Array).buffer, (r1.model as Float32Array).buffer);
    assert.deepEqual(Array.from(r2.model as Float32Array), Array.from(r1.model as Float32Array));

    // Story request uses the same cache and returns compact schema (no profiles).
    fakeSelf.onmessage!({ data: { type: 'story-fit', reqId: 'story-1', req } });
    assert.equal(posted.length, 3);
    const story = posted[2];
    assert.equal(story.msg.type, 'story-result');
    assert.equal(story.msg.reqId, 'story-1');
    assert.equal(story.msg.cached, true);
    const sr = story.msg.result as Record<string, unknown>;
    assert.equal('profiles' in sr, false);
    assert.deepEqual(sr.comps, expected.comps);
    assert.equal(story.transfer.length, 1);
    assert.equal(story.transfer[0], (sr.model as Float32Array).buffer);
  });

  it('supports cancel, clear, invalid cancel keys, and unknown message types safely', async () => {
    const { fakeSelf, posted } = installFakeSelf();
    await loadFitWorker();

    const rA = makeValidFitReq({ id: 'ray_a' });
    const rB = makeValidFitReq({ id: 'ray_b' });
    const rC = makeValidFitReq({ id: 'ray_c' });
    const keyB = fit.cacheKey(rB);

    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'a', req: rA } });
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'b', req: rB } });
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'c', req: rC } });
    fakeSelf.onmessage!({ data: { type: 'cancel', keys: [keyB, 123, null] } });
    await flush(50);

    const doneIds = posted.filter((p) => p.msg.type === 'result').map((p) => p.msg.reqId);
    assert.deepEqual(doneIds, ['a', 'c']);

    const rD = makeValidFitReq({ id: 'ray_d' });
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'd', req: rD } });
    fakeSelf.onmessage!({ data: { type: 'clear' } });
    await flush(30);
    assert.equal(posted.some((p) => p.msg.reqId === 'd'), false);

    // Invalid cancel payloads and unknown/non-serializable message types.
    const beforeErr = posted.length;
    fakeSelf.onmessage!({ data: { type: 'cancel', reqId: 10, keys: 'not-array' } });
    fakeSelf.onmessage!({ data: { type: 'cancel', reqId: 11, keys: 12345 } });
    fakeSelf.onmessage!({ data: { type: 'cancel', reqId: 12, keys: Array.from({ length: 4097 }, () => 'k') } });
    fakeSelf.onmessage!({ data: { type: BigInt(123), reqId: 13 } });
    fakeSelf.onmessage!({ data: { type: SCRIPT_TAG_PAYLOAD, reqId: Symbol('bad') } });
    fakeSelf.onmessage!(null);
    fakeSelf.onmessage!({ data: 'not-an-object' });

    const errs = posted.slice(beforeErr);
    assert.equal(errs.length, 7);
    for (const e of errs) {
      assert.equal(e.msg.type, 'error');
      assert.equal(typeof e.msg.message, 'string');
    }
    assert.equal(errs[4].msg.reqId, null);
    assert.ok(String(errs[4].msg.message).includes(SCRIPT_TAG_PAYLOAD));
  });

  it('validates fit and story-fit requests and returns story-error for story-fit failures', async () => {
    const { fakeSelf, posted } = installFakeSelf();
    await loadFitWorker();

    const base = makeValidFitReq();
    const invalidReqs: unknown[] = [
      null,
      [],
      { ...base, R: -100 },
      { ...base, R: Number.NaN },
      { ...base, snr: -1 },
      { ...base, snr: Number.NaN },
      { ...base, atom: null },
      { ...base, atom: { ...base.atom, lam0_A: 0 } },
      { ...base, atom: { ...base.atom, f: -1 } },
      { ...base, atom: { ...base.atom, gamma_s: Number.NaN } },
      { ...base, line: { ...base.line, n: 0 } },
      { ...base, line: { ...base.line, n: 200001 } },
      { ...base, line: { ...base.line, du: 0 } },
      { ...base, line: { ...base.line, u0: Number.POSITIVE_INFINITY } },
      { ...base, line: { ...base.line, flux: new Float64Array(0) } },
      { ...base, line: { ...base.line, flux: new Float64Array(200001) } },
      { ...base, vSys: Number.NaN },
      { ...base, data: { ...base.data, v: new Float64Array(200001) } },
      { ...base, data: { ...base.data, flux: new Float64Array(1) } },
      { ...base, data: { ...base.data, sigma: 0 } },
      { ...base, data: { ...base.data, sigma: -0.1 } },
      { ...base, seeds: Array.from({ length: 2049 }, () => []) },
      { ...base, regions: Array.from({ length: 2049 }, () => []) },
      { ...base, compKeys: Array.from({ length: 65 }, (_, i) => `k${i}`) },
      { ...base, params: { maxIt: Number.POSITIVE_INFINITY } },
      { ...base, params: { capMs: 999999 } },
      { ...base, params: [] },
    ];

    for (let i = 0; i < invalidReqs.length; i++) {
      fakeSelf.onmessage!({
        data: {
          type: i % 2 === 0 ? 'fit' : 'story-fit',
          reqId: i,
          req: invalidReqs[i],
        },
      });
    }
    await flush(20);

    assert.equal(posted.length, invalidReqs.length);
    for (let i = 0; i < invalidReqs.length; i++) {
      assert.equal(posted[i].msg.type, i % 2 === 0 ? 'error' : 'story-error');
      assert.equal(posted[i].msg.reqId, i);
      assert.equal(typeof posted[i].msg.message, 'string');
    }

    // R=0 and snr=0 with empty seeds/regions stay valid and yield no_seeds.
    const noSeedsReq = makeValidFitReq({
      id: 'no_seeds_ray',
      R: 0,
      snr: 0,
      data: { v: base.data.v, flux: base.data.flux, sigma: 0 },
      seeds: [],
      regions: [],
    });
    const beforeNoSeeds = posted.length;
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'ns-1', req: noSeedsReq } });
    await flush(30);
    assert.equal(posted[beforeNoSeeds].msg.type, 'result');
    assert.equal((posted[beforeNoSeeds].msg.result as Record<string, unknown>).status, 'no_seeds');
  });

  it('guards LRU cacheSize corruption, invalid fitPanel returns, throwing cacheKey, and pump deadlock recovery', async () => {
    let behavior = 'ok';
    const { fakeSelf, posted } = installFakeSelf((msg, transfer) => {
      const m = msg as Record<string, unknown>;
      if (m.reqId === 'post-throw' && m.type === 'story-result' && Array.isArray(transfer) && transfer.length > 0) {
        throw new Error('story transfer failed');
      }
    });
    await loadFitWorker({
      FIT_PARAMS: { cacheSize: Number.NaN },
      cacheKey(req: unknown) {
        const r = req as Record<string, unknown>;
        if (r.id === 'key-throw') throw new Error('bad key');
        if (r.id === 'key-huge') return 'k'.repeat(3000);
        return `fit/1|${String(r.id)}`;
      },
      fitPanel() {
        if (behavior === 'throw') throw new Error('fit exploded');
        if (behavior === 'null') return null;
        if (behavior === 'bad-comps') return { status: 'ok', comps: 'nope', windows: [] };
        if (behavior === 'bad-profile') return { status: 'ok', comps: [], windows: [], model: new Float32Array(2), profiles: [{}] };
        return {
          status: 'ok',
          comps: [{ v: 0, logN: 13.5, b: 15 }],
          windows: [[-10, 10]],
          model: new Float32Array([1, 0.5]),
          profiles: [new Float32Array([1, 0.5])],
          chi2: 1.2,
        };
      },
    });

    const req = (id: string) => makeValidFitReq({ id });

    fakeSelf.onmessage!({ data: { type: 'story-fit', reqId: 'kt', req: req('key-throw') } });
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'kh', req: req('key-huge') } });
    behavior = 'throw';
    fakeSelf.onmessage!({ data: { type: 'story-fit', reqId: 'ft', req: req('r1') } });
    await flush(25);
    behavior = 'null';
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'fn', req: req('r2') } });
    await flush(25);
    behavior = 'bad-comps';
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'fc', req: req('r3') } });
    await flush(25);
    behavior = 'bad-profile';
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'fp', req: req('r4') } });
    await flush(25);
    behavior = 'ok';
    fakeSelf.onmessage!({ data: { type: 'story-fit', reqId: 'post-throw', req: req('r5') } });
    await flush(25);
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'alive', req: req('r6') } });
    await flush(25);

    assert.equal(posted.find((p) => p.msg.reqId === 'kt')?.msg.type, 'story-error');
    assert.equal(posted.find((p) => p.msg.reqId === 'kh')?.msg.type, 'error');
    assert.equal(posted.find((p) => p.msg.reqId === 'ft')?.msg.type, 'story-error');
    assert.equal(posted.find((p) => p.msg.reqId === 'ft')?.msg.message, 'fit exploded');
    assert.match(String(posted.find((p) => p.msg.reqId === 'fn')?.msg.message), /invalid result/);
    assert.match(String(posted.find((p) => p.msg.reqId === 'fc')?.msg.message), /invalid result/);
    assert.match(String(posted.find((p) => p.msg.reqId === 'fp')?.msg.message), /invalid profiles\[0\] buffer/);
    assert.equal(posted.find((p) => p.msg.reqId === 'post-throw')?.msg.type, 'story-error');
    assert.equal(posted.find((p) => p.msg.reqId === 'alive')?.msg.type, 'result');
  });

  it('evicts least-recently-used entries strictly according to FIT_PARAMS.cacheSize', async () => {
    let fits = 0;
    const { fakeSelf, posted } = installFakeSelf();
    await loadFitWorker({
      FIT_PARAMS: { cacheSize: 2 },
      cacheKey: (req: unknown) => `fit/1|${String((req as Record<string, unknown>).id)}`,
      fitPanel() {
        fits++;
        return {
          status: 'ok',
          comps: [],
          windows: [],
          model: new Float32Array([1]),
          profiles: [],
        };
      },
    });

    const req = (id: string) => makeValidFitReq({ id });
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'a1', req: req('a') } });
    await flush(20);
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'b1', req: req('b') } });
    await flush(20);
    // Touch 'a' so 'b' becomes least-recently-used.
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'a2', req: req('a') } });
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'c1', req: req('c') } });
    await flush(20);
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'a3', req: req('a') } });
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'b2', req: req('b') } });
    await flush(20);

    assert.equal(fits, 4); // a, b, c, and evicted b
    assert.equal(posted.find((p) => p.msg.reqId === 'a2')?.msg.cached, true);
    assert.equal(posted.find((p) => p.msg.reqId === 'a3')?.msg.cached, true);
    assert.equal(posted.find((p) => p.msg.reqId === 'b2')?.msg.cached, false);
  });

  it('does not poison LRU cache or evict valid entries on invalid fitPanel returns, and ensures story-fit -> fit cache compatibility', async () => {
    let calls = 0;
    let mode: 'valid' | 'bad-comps' | 'missing-windows' = 'valid';
    const { fakeSelf, posted } = installFakeSelf();
    await loadFitWorker({
      FIT_PARAMS: { cacheSize: 1 },
      cacheKey: (req: unknown) => `fit/1|${String((req as Record<string, unknown>).id)}`,
      fitPanel() {
        calls++;
        if (mode === 'bad-comps') {
          return { status: 'ok', comps: 'nope', windows: [] };
        }
        if (mode === 'missing-windows') {
          return { status: 'ok', comps: [], model: new Float32Array([1]) };
        }
        return {
          status: 'ok',
          comps: [{ v: 0, logN: 13.5, b: 15 }],
          windows: [[-10, 10]],
          model: new Float32Array([1, 0.5]),
          profiles: [new Float32Array([1, 0.5])],
          chi2: 1.2,
        };
      },
    });

    const req = (id: string) => makeValidFitReq({ id });

    // Seed valid entry in size-1 cache.
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'seed-1', req: req('seed') } });
    await flush(20);
    assert.equal(posted.find((p) => p.msg.reqId === 'seed-1')?.msg.type, 'result');
    assert.equal(calls, 1);

    // Invalid fitPanel return must fail with key intact and must NOT cache or evict 'seed'.
    mode = 'bad-comps';
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'poison-1', req: req('poison') } });
    await flush(20);
    const p1 = posted.find((p) => p.msg.reqId === 'poison-1')?.msg;
    assert.equal(p1?.type, 'error');
    assert.equal(p1?.key, 'fit/1|poison');

    // 'seed' must still be cached (was not evicted by invalid 'poison').
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'seed-hit', req: req('seed') } });
    const seedHit = posted.find((p) => p.msg.reqId === 'seed-hit')?.msg;
    assert.equal(seedHit?.type, 'result');
    assert.equal(seedHit?.cached, true);
    assert.equal(calls, 2);

    // Re-requesting 'poison' must retry fitPanel (not serve poisoned cache) and preserve key on error or succeed once valid.
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'poison-2', req: req('poison') } });
    await flush(20);
    const p2 = posted.find((p) => p.msg.reqId === 'poison-2')?.msg;
    assert.equal(p2?.type, 'error');
    assert.equal(p2?.key, 'fit/1|poison');
    assert.equal(calls, 3);

    mode = 'valid';
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'poison-3', req: req('poison') } });
    await flush(20);
    const p3 = posted.find((p) => p.msg.reqId === 'poison-3')?.msg;
    assert.equal(p3?.type, 'result');
    assert.equal(p3?.cached, false);
    assert.equal(p3?.key, 'fit/1|poison');
    assert.equal(calls, 4);

    // story-fit returning a result missing windows must fail without poisoning the shared cache for fit.
    mode = 'missing-windows';
    fakeSelf.onmessage!({ data: { type: 'story-fit', reqId: 'sf-bad', req: req('cross') } });
    await flush(20);
    const sfBad = posted.find((p) => p.msg.reqId === 'sf-bad')?.msg;
    assert.equal(sfBad?.type, 'story-error');
    assert.equal(sfBad?.key, 'fit/1|cross');
    assert.equal(calls, 5);

    mode = 'valid';
    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'f-after-bad-sf', req: req('cross') } });
    await flush(20);
    const fAfterBad = posted.find((p) => p.msg.reqId === 'f-after-bad-sf')?.msg;
    assert.equal(fAfterBad?.type, 'result');
    assert.equal(fAfterBad?.cached, false);
    assert.equal(calls, 6);

    // Valid story-fit caches normalized entry that serves subsequent fit cache hits cleanly.
    fakeSelf.onmessage!({ data: { type: 'story-fit', reqId: 'sf-ok', req: req('shared-ok') } });
    await flush(20);
    const sfOk = posted.find((p) => p.msg.reqId === 'sf-ok')?.msg;
    assert.equal(sfOk?.type, 'story-result');
    assert.equal(sfOk?.cached, false);
    assert.equal(calls, 7);

    fakeSelf.onmessage!({ data: { type: 'fit', reqId: 'f-hit-from-sf', req: req('shared-ok') } });
    const fHitFromSf = posted.find((p) => p.msg.reqId === 'f-hit-from-sf')?.msg;
    assert.equal(fHitFromSf?.type, 'result');
    assert.equal(fHitFromSf?.cached, true);
    assert.equal(fHitFromSf?.key, 'fit/1|shared-ok');
    assert.ok(fHitFromSf?.result && typeof fHitFromSf.result === 'object');
    assert.deepEqual((fHitFromSf.result as Record<string, unknown>).windows, [[-10, 10]]);
    assert.equal(calls, 7);
  });
});
