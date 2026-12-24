import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SpectraPane } from '../components/SpectraPane';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { IonSpectrum } from '../types';

function mockSpectrum(): IonSpectrum {
  const n = 41;
  const velocity = new Float32Array(n);
  const intrinsic = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    velocity[i] = -200 + i * 10;
    intrinsic[i] = i === 20 ? 0.1 : 1;
  }
  return {
    ionId: 'OVI',
    label: 'O VI 1032',
    wavelengthA: 1031.926,
    band: 'UV',
    velocity,
    intrinsic,
    voigtFit: new Float32Array(intrinsic),
    noisy: new Float32Array(intrinsic),
    logNTotal: 14.2,
    ewMilliA: 120,
    components: [],
  };
}

// The fit row must hold the height of a finished result (24 px CSV button) while it still reads "fitting…",
// otherwise the inspector grows and the spectra canvases shrink when the fit arrives (measured 10.7 px at 1440x900).
describe('Spectra fit readout reserves its row height', () => {
  it('mounted fit-readout row sets min-height matching the result row', async () => {
    await withDom(async ({ document }) => {
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.appendChild(pane.el);
      const prevFit = store.get().spectraControls.showFitComponents;
      try {
        store.updateSpectraControls({ showFitComponents: true });
        pane.loadImportedSpectrumTable({ filename: 'x.csv', rowCount: 41 } as never, mockSpectrum());
        // The inspector renders asynchronously: poll for the row rather than sleeping a fixed time.
        let row: HTMLElement | null = null;
        for (let i = 0; i < 100 && !row; i++) {
          row = pane.el.querySelector<HTMLElement>('[data-slot="fit-readout"]');
          if (!row) await new Promise((r) => setTimeout(r, 50));
        }
        assert.ok(row, 'fit-readout row not found');
        assert.equal(row.style.minHeight, '28px');
        // the column row (total, gas, warnings) is there at full height before the fit arrives
        const column = pane.el.querySelector<HTMLElement>('[data-slot="fit-column"]');
        assert.ok(column, 'fit-column row not found');
        assert.deepEqual([column.style.height, column.style.overflow, column.textContent?.trim()], ['16px', 'hidden', '']);
      } finally {
        store.updateSpectraControls({ showFitComponents: prevFit });
        pane.destroy();
      }
    });
  });
});
