import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { syntheticIfuFovSpaxels } from '../IfuViewerModal';

const src = readFileSync(resolve(process.cwd(), 'src', 'components', 'IfuViewerModal.ts'), 'utf8');

describe('IFU viewer synthetic instrument mode (87C)', () => {
  it('derives the field from the instrument field and spaxel scale, clamped to 4..64', () => {
    assert.equal(syntheticIfuFovSpaxels(3.0, 0.1), 30); // NIRSpec 3" / 0.1"
    assert.equal(syntheticIfuFovSpaxels(180, 30), 6); // XRISM 6x6 array
    assert.equal(syntheticIfuFovSpaxels(60, 0.2), 64); // MUSE 300 spaxels -> 64 cut-out
    assert.equal(syntheticIfuFovSpaxels(0.5, 0.2), 4);
  });

  it('lives inside the existing viewer and goes through /api/ifu/load', () => {
    assert.match(src, /data-ifu-instrument/);
    assert.match(src, /synthetic: req\.synthetic/);
    assert.match(src, /fetchSyntheticIfuFits/);
    assert.doesNotMatch(src, /data-ifu-observe[^>]*\stitle=/);
  });
});
