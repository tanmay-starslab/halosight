import assert from 'node:assert/strict';
import { it } from 'node:test';
import { withDom } from '../../../test/domHarness';
import { AnalysisView } from '../../AnalysisView';

it('the phase plot shows the gas a cast ray came with, also after a catalogue change, and none for a stored ray', async () => {
  await withDom(async () => {
    const view = new AnalysisView({} as never);
    const inner = view as unknown as { phaseParcels: unknown[]; phaseFromRustSamples: boolean; rebuildPlotsData(): void };
    try {
      view.setLosProfile([
        { s_kpc: -10, log_nh: -4, log_t: 5, log_z: -1, v_los_kms: 20 },
        { s_kpc: 10, log_nh: -3, log_t: 4.2, log_z: -0.5, v_los_kms: -5 },
      ]);
      assert.equal(inner.phaseParcels.length, 2);
      // what loading another catalogue resets
      inner.phaseFromRustSamples = false;
      inner.phaseParcels = [];
      inner.rebuildPlotsData();
      assert.equal(inner.phaseParcels.length, 2);
      view.setLosProfile(null);
      inner.rebuildPlotsData();
      assert.equal(inner.phaseParcels.length, 0);
      assert.equal(inner.phaseFromRustSamples, false);
    } finally {
      view.destroy();
    }
  });
});
