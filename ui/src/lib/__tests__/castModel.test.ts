import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { castModelKey } from '../castModel';

describe('castModelKey', () => {
  const hosted = { id: 'tng50-342447' };

  it('changes with the CLOUDY model for live raycasts', () => {
    assert.notEqual(
      castModelKey('hf-cloud', hosted, true, 'c17-fg11'),
      castModelKey('hf-cloud', hosted, true, 'c23-fg20'),
    );
    assert.notEqual(
      castModelKey('rust-local', hosted, false, 'c17-fg11'),
      castModelKey('rust-local', hosted, false, 'c23-fg20'),
    );
    assert.equal(castModelKey('hf-cloud', { id: 'native-demo' }, false, 'c23-fg20'), 'c23-fg20');
    assert.equal(castModelKey('hf-cloud', { id: 'x', hdf5Path: '/d/snap.hdf5' }, false, 'c23-fg20'), 'c23-fg20');
  });

  it('ignores the model for precomputed hosted catalog spectra', () => {
    assert.equal(castModelKey('hf-cloud', hosted, false, 'c17-fg11'), '');
    assert.equal(castModelKey('hf-cloud', hosted, false, 'c23-fg20'), '');
  });
});
