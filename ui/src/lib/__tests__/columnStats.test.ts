import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { coveringCurveKpc } from '../columnStats';

describe('coveringCurveKpc', () => {
  it('places f_c at radial bin centres in kpc', () => {
    const pts = coveringCurveKpc({
      rvir_kpc: 200,
      r_rvir_edges: [0, 0.25, 0.5, 0.75],
      covering: [{ log_n_min: 14, f_c: [1, 0.5, 0] }],
    });
    assert.deepEqual(pts, [
      { rKpc: 25, fc: 1 },
      { rKpc: 75, fc: 0.5 },
      { rKpc: 125, fc: 0 },
    ]);
  });

  it('turns empty annuli (JSON null) into gaps and tolerates a missing threshold', () => {
    const stats = {
      rvir_kpc: 100,
      r_rvir_edges: [0, 0.5, 1],
      covering: [{ log_n_min: 13.5, f_c: [null, 0.2] }],
    };
    assert.equal(coveringCurveKpc(stats)[0].fc, null);
    assert.equal(coveringCurveKpc(stats)[1].fc, 0.2);
    assert.deepEqual(coveringCurveKpc(stats, 3), []);
  });
});
