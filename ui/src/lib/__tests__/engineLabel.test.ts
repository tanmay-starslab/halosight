import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import {
  DETECTED_ONLY_TOOLTIP,
  detectedOnlyLabel,
  setDetectedOnlyBadge,
} from '../engineLabel';

describe('engineLabel', () => {
  it('formats single and multiple packages cleanly', () => {
    assert.equal(detectedOnlyLabel('galax 0.5.1'), 'galax 0.5.1 installed');
    assert.equal(
      detectedOnlyLabel('emcee 3.1.4, dynesty 2.1.2'),
      'emcee 3.1.4, dynesty 2.1.2 installed',
    );
    assert.equal(detectedOnlyLabel('pynbody , tangos '), 'pynbody, tangos installed');
    assert.equal(detectedOnlyLabel('galax '), 'galax installed');
    assert.equal(detectedOnlyLabel('  ,  galax ,, pynbody , , '), 'galax, pynbody installed');
  });

  it('falls back honestly on empty, punctuation-only, or non-string inputs and strips control chars', () => {
    assert.equal(detectedOnlyLabel(''), 'Installed');
    assert.equal(detectedOnlyLabel('   \t\n  '), 'Installed');
    assert.equal(detectedOnlyLabel(' , , '), 'Installed');
    assert.equal(detectedOnlyLabel(null as unknown as string), 'Installed');
    assert.equal(detectedOnlyLabel(undefined as unknown as string), 'Installed');
    assert.equal(detectedOnlyLabel(42 as unknown as string), 'Installed');
    assert.equal(detectedOnlyLabel('PyNeb\r\n1.1.32\x00'), 'PyNeb 1.1.32 installed');
  });

  it('writes textContent without HTML injection and sets the detected-only tooltip', async () => {
    await withDom(async ({ document }) => {
      const badge = document.createElement('span');
      const payload = '<img src=x onerror=alert(1)>';
      setDetectedOnlyBadge(badge, payload);
      assert.equal(badge.textContent, `${payload} installed`);
      assert.equal(badge.querySelector('img'), null);
      assert.equal(badge.dataset.tooltip, DETECTED_ONLY_TOOLTIP);

      // Runtime safety when element is missing
      assert.doesNotThrow(() => setDetectedOnlyBadge(null as unknown as HTMLElement, 'pyneb'));
    });
  });
});
