import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

// The fit row must hold the height of a finished result (24 px CSV button) while it still reads "fitting…",
// otherwise the inspector grows and the spectra canvases shrink when the fit arrives (measured 10.7 px at 1440x900).
describe('Spectra fit readout reserves its row height', () => {
  it('fit-readout row sets min-height matching the result row', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/components/SpectraPane.ts'), 'utf8');
    const row = src.match(/data-slot="fit-readout" style="([^"]*)"/);
    assert.ok(row, 'fit-readout row not found');
    assert.match(row[1], /min-height:28px/);
  });
});
