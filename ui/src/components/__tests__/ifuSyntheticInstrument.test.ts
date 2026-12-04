import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { PPV_LINES, REST_LINE_MARKERS, syntheticIfuFovSpaxels } from '../IfuViewerModal';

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

  it('simulation PPV cubes share the viewer: one source select, single-transition lines only', () => {
    assert.match(src, /data-ifu-source/);
    assert.match(src, /ppv: req\.ppv/);
    assert.match(src, /fetchPpvFits/);
    const ids = PPV_LINES.map(([id]) => id);
    for (const doublet of ['OVI_1032', 'CIV_1548', 'MgII_2798', 'OII_3727', 'OVIII_18.97']) {
      assert.ok(!ids.includes(doublet), doublet);
    }
    assert.ok(ids.includes('Ha_6563'));
  });

  it('rest-line markers are vacuum wavelengths (NIST ASD), matching the vacuum viewer axis', () => {
    const want: Record<string, number> = { ha: 6564.6, oiii: 5008.24, nii: 6585.27, lya: 1215.67 };
    for (const m of REST_LINE_MARKERS) assert.ok(Math.abs(m.wavelengthA - want[m.id]) < 0.02, m.id);
  });
});
