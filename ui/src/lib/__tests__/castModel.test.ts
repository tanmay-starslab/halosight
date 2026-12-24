import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { modelChangeRecasts } from '../castModel';

describe('modelChangeRecasts', () => {
  it('recasts live spectra', () => {
    assert.equal(modelChangeRecasts('rust-local'), true);
  });

  it('keeps precomputed hosted catalog spectra', () => {
    assert.equal(modelChangeRecasts('hf-cloud'), false);
  });

  it('recasts safely for unexpected or prototype-key runtime inputs', () => {
    const badInputs: unknown[] = [
      '',
      'hf-cloud ',
      'HF-CLOUD',
      '__proto__',
      'constructor',
      'toString',
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -1,
      {},
      [],
      '<script>alert(1)</script>',
    ];
    for (const input of badInputs) {
      assert.equal(
        modelChangeRecasts(input as 'rust-local' | 'hf-cloud'),
        true,
        `expected recast=true for ${String(input)}`,
      );
    }
  });
});
