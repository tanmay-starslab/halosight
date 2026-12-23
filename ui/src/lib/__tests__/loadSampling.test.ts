import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { loadSamplingLabel, mapSamplingLabel } from '../loadSampling';

describe('loadSamplingLabel', () => {
  it('is empty for a full load', () => {
    for (const s of [null, undefined, {}, { stride_factor: 1 }, { stride_factor: Number.NaN }, { sampling: 'full' }]) {
      assert.equal(loadSamplingLabel(s), '');
    }
  });

  it('names the stride of a rescaled load', () => {
    assert.equal(loadSamplingLabel({ stride_factor: 8, sampling: 'stride', extensive_rescaled: true }), 'Subsampled 1 in 8');
    assert.equal(loadSamplingLabel({ stride_factor: 13.0002, sampling: 'stride', extensive_rescaled: true }), 'Subsampled 1 in 13');
    assert.equal(loadSamplingLabel({ stride_factor: 2.56, sampling: 'stride', extensive_rescaled: true }), 'Subsampled 1 in 2.6');
  });

  it('says so when totals could not be rescaled', () => {
    assert.equal(
      loadSamplingLabel({ stride_factor: 24, sampling: 'blocks', extensive_rescaled: false }),
      'Subsampled 1 in 24 in blocks, totals not rescaled',
    );
    // an older server sends no flag: never claim a rescale it did not report
    assert.equal(loadSamplingLabel({ stride_factor: 8, sampling: 'stride' }), 'Subsampled 1 in 8, totals not rescaled');
  });

  it('reads the map provenance block', () => {
    assert.equal(
      mapSamplingLabel({ source: 'server_snapshot', load_sampling: { stride_factor: 15, extensive_rescaled: true } }),
      'Subsampled 1 in 15',
    );
    assert.equal(mapSamplingLabel({ source: 'server_snapshot' }), '');
    assert.equal(mapSamplingLabel(undefined), '');
  });
});
