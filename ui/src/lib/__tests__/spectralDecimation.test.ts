import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decimateMinMaxEnvelope, decimateMinMaxPairs } from '../spectralDecimation';

describe('spectralDecimation (CARTA min/max envelope)', () => {
  it('preserves narrow 1-channel absorption troughs and emission spikes on 10,000 channels', () => {
    const n = 10_000;
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      x[i] = -500 + i * 0.1;
      y[i] = 1.0;
    }
    // Single-channel narrow absorption trough and narrow emission spike
    y[1_729] = 0.03;
    y[6_421] = 4.25;

    const env = decimateMinMaxEnvelope(x, y, 250);
    assert.equal(env.decimated, true);
    assert.equal(env.originalCount, n);
    assert.equal(env.x.length, env.y.length);
    assert.ok(env.x.length <= 500, `expected <= 500 points, got ${env.x.length}`);

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < env.y.length; i++) {
      if (env.y[i] < minY) minY = env.y[i];
      if (env.y[i] > maxY) maxY = env.y[i];
      if (i > 0) {
        assert.ok(env.x[i] >= env.x[i - 1], 'x coordinates must remain monotonically non-decreasing');
      }
    }
    assert.ok(Math.abs(minY - 0.03) < 1e-12, `narrow trough aliased: minY=${minY}`);
    assert.ok(Math.abs(maxY - 4.25) < 1e-12, `narrow spike aliased: maxY=${maxY}`);
  });

  it('passes through short arrays without decimation and filters non-finite samples', () => {
    const x = [0, 1, 2, 3, 4];
    const y = [1, Number.NaN, 0.2, Number.POSITIVE_INFINITY, 1];
    const env = decimateMinMaxEnvelope(x, y, 100);
    assert.equal(env.decimated, false);
    assert.deepEqual(env.x, [0, 2, 4]);
    assert.deepEqual(env.y, [1, 0.2, 1]);
  });

  it('decimateMinMaxPairs preserves extrema on high-resolution IFU spaxel spectra', () => {
    const pairs: Array<{ v: number; f: number }> = [];
    for (let i = 0; i < 4096; i++) {
      pairs.push({ v: -400 + i * 0.2, f: 0.5 });
    }
    pairs[911].f = 0.01;
    pairs[3100].f = 12.8;

    const dec = decimateMinMaxPairs(pairs, 180);
    assert.ok(dec.length <= 360);
    const minF = Math.min(...dec.map((p) => p.f));
    const maxF = Math.max(...dec.map((p) => p.f));
    assert.equal(minF, 0.01);
    assert.equal(maxF, 12.8);
  });

  it('decimateMinMaxPairs filters non-finite entries in the non-decimated early return', () => {
    const pairs = [
      { v: -100, f: 1.0 },
      { v: Number.NaN, f: 0.8 },
      { v: 0, f: Number.POSITIVE_INFINITY },
      { v: 50, f: Number.NaN },
      { v: 100, f: 0.4 },
    ];
    const out = decimateMinMaxPairs(pairs, 50);
    assert.deepEqual(out, [
      { v: -100, f: 1.0 },
      { v: 100, f: 0.4 },
    ]);
  });

  it('handles empty, mismatched, and null/undefined array inputs safely', () => {
    assert.deepEqual(decimateMinMaxEnvelope([], [], 10), {
      x: [],
      y: [],
      originalCount: 0,
      decimated: false,
    });
    assert.deepEqual(
      decimateMinMaxEnvelope(null as unknown as number[], [1, 2], 10),
      { x: [], y: [], originalCount: 0, decimated: false },
    );
    assert.deepEqual(
      decimateMinMaxEnvelope([1, 2], undefined as unknown as number[], 10),
      { x: [], y: [], originalCount: 0, decimated: false },
    );

    const shortY = decimateMinMaxEnvelope([0, 1, 2, 3, 4, 5, 6, 7], [1, 0.2, 3, 0.5], 1);
    assert.equal(shortY.originalCount, 4);
    assert.equal(shortY.decimated, true);
    assert.deepEqual(shortY.x, [1, 2]);
    assert.deepEqual(shortY.y, [0.2, 3]);

    const shortX = decimateMinMaxEnvelope([10, 20, 30], [5, 1, 9, 100, -100], 1);
    assert.equal(shortX.originalCount, 3);
    assert.equal(shortX.decimated, true);
    assert.deepEqual(shortX.x, [20, 30]);
    assert.deepEqual(shortX.y, [1, 9]);

    assert.deepEqual(decimateMinMaxPairs([], 10), []);
    assert.deepEqual(decimateMinMaxPairs(null as unknown as Array<{ v: number; f: number }>, 10), []);
  });

  it('bypasses decimation for zero, negative, fractional, NaN, and Infinity maxBuckets', () => {
    const x = [0, 1, 2, 3, 4, 5];
    const y = [1, 2, 3, 4, 5, 6];
    for (const buckets of [0, -5, 0.9, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const env = decimateMinMaxEnvelope(x, y, buckets);
      assert.equal(env.decimated, false);
      assert.deepEqual(env.x, x);
      assert.deepEqual(env.y, y);
      const pairs = decimateMinMaxPairs(x.map((v, i) => ({ v, f: y[i] })), buckets);
      assert.equal(pairs.length, 6);
    }
  });

  it('handles non-monotonic, duplicate, descending, constant, and extreme finite coordinates', () => {
    // Non-monotonic and duplicate x preserve original index order and exact min/max
    const xNonMono = [10, 10, -5, 20, 20, 3];
    const yNonMono = [1, 4, -2, 0.5, 0.5, 3];
    const envNm = decimateMinMaxEnvelope(xNonMono, yNonMono, 1);
    assert.equal(envNm.decimated, true);
    assert.deepEqual(envNm.x, [10, -5]);
    assert.deepEqual(envNm.y, [4, -2]);

    // Descending x remains descending
    const xDesc = Array.from({ length: 100 }, (_, i) => 100 - i);
    const yDesc = Array.from({ length: 100 }, (_, i) => Math.sin(i * 0.2));
    const envDesc = decimateMinMaxEnvelope(xDesc, yDesc, 10);
    assert.equal(envDesc.decimated, true);
    for (let i = 1; i < envDesc.x.length; i++) {
      assert.ok(envDesc.x[i] <= envDesc.x[i - 1]);
    }

    // Flat constant bucket emits exactly 1 point per bucket
    const xFlat = Array.from({ length: 40 }, (_, i) => i);
    const yFlat = new Float64Array(40).fill(1.0);
    const envFlat = decimateMinMaxEnvelope(xFlat, yFlat, 4);
    assert.equal(envFlat.x.length, 4);
    assert.deepEqual(envFlat.y, [1, 1, 1, 1]);

    // Extreme finite values survive intact without overflow
    const envExt = decimateMinMaxEnvelope(
      [0, 1, 2, 3, 4],
      [0, Number.MAX_VALUE, 0, -Number.MAX_VALUE, 0],
      1,
    );
    assert.deepEqual(envExt.x, [1, 3]);
    assert.deepEqual(envExt.y, [Number.MAX_VALUE, -Number.MAX_VALUE]);
  });

  it('skips all-non-finite buckets and null pair entries during decimation', () => {
    const x = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const y = [
      Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN,
      1.0, 0.1, 3.0, 1.0,
      Number.NaN, Number.NaN, Number.NaN, Number.NaN,
    ];
    const env = decimateMinMaxEnvelope(x, y, 3);
    assert.equal(env.decimated, true);
    assert.deepEqual(env.x, [5, 6]);
    assert.deepEqual(env.y, [0.1, 3.0]);

    const pairs = [
      null as unknown as { v: number; f: number },
      { v: 1, f: Number.NaN },
      { v: 2, f: 0.2 },
      { v: 3, f: 5.5 },
      undefined as unknown as { v: number; f: number },
      { v: 5, f: Number.NEGATIVE_INFINITY },
      { v: 6, f: 1.0 },
      { v: 7, f: 1.0 },
    ];
    const dec = decimateMinMaxPairs(pairs, 2);
    assert.deepEqual(dec, [
      { v: 2, f: 0.2 },
      { v: 3, f: 5.5 },
      { v: 6, f: 1.0 },
    ]);
    assert.deepEqual(
      decimateMinMaxPairs([null as unknown as { v: number; f: number }, { v: 1, f: 2 }], 10),
      [{ v: 1, f: 2 }],
    );
  });
});
