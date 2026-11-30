import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { modelChangeRecasts } from '../castModel';

describe('modelChangeRecasts', () => {
  it('recasts live spectra, including the hosted-fetch fallback', () => {
    // The /api/spectrum fallback for a hosted object reports 'rust-local', so it recasts.
    assert.equal(modelChangeRecasts('rust-local'), true);
    assert.equal(modelChangeRecasts('synthetic'), true);
  });

  it('keeps precomputed hosted catalog spectra', () => {
    assert.equal(modelChangeRecasts('hf-cloud'), false);
  });
});
