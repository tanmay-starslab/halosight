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
});
