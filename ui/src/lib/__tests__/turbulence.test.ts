import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { lineCastKey, mapRustSpectraPayload } from '../../api/coreClient';
import { buildReproducibleScriptsForContext } from '../../components/ExportModal';
import { DEFAULT_B_TURB_KMS } from '../../data/catalog';
import { store } from '../../state/store';
import { sanitizeSpectraControlsImport } from '../mainLifecycleGuards';

/** The synthesis block the app sends for the current settings. */
const sentBTurb = (): number => {
  const st = store.get();
  const key = lineCastKey({
    object: st.activeObject,
    ray: st.ray,
    controls: st.spectraControls,
    engineMode: 'rust-local',
    model: 'c23-fg20',
  });
  return Number(/"b_turb_kms":([\d.]+)/.exec(key)![1]);
};

describe('turbulent broadening', () => {
  it('is zero until the user sets it, and then goes to the server', () => {
    assert.equal(DEFAULT_B_TURB_KMS, 0);
    assert.equal(sentBTurb(), 0);
    store.updateSpectraControls({ bTurbKms: 5 });
    assert.equal(sentBTurb(), 5);
    // Another setting leaves it alone; a bad value does not reach the server.
    store.updateSpectraControls({ snr: 30 });
    store.updateSpectraControls({ bTurbKms: Number.NaN });
    assert.equal(sentBTurb(), 5);
    store.updateSpectraControls({ bTurbKms: DEFAULT_B_TURB_KMS });
  });

  it('a saved session keeps a value it stored, and one without a value stores none', () => {
    assert.equal(sanitizeSpectraControlsImport({ rUV: 20000, bTurbKms: 5 }).bTurbKms, 5);
    assert.equal(sanitizeSpectraControlsImport({ bTurbKms: 0 }).bTurbKms, 0);
    assert.ok(!('bTurbKms' in sanitizeSpectraControlsImport({ rUV: 20000 })));
    assert.ok(!('bTurbKms' in sanitizeSpectraControlsImport({ bTurbKms: 'fast' })));
  });

  it('a spectrum carries the value the server reports, not the current setting', () => {
    const row = { name: 'OVI', velocity_kms: [0], flux_true: [1], flux_observed: [1] };
    assert.equal(mapRustSpectraPayload([{ ...row, b_turb_kms: 5 }])[0].bTurbKms, 5);
    assert.equal(mapRustSpectraPayload([row])[0].bTurbKms, undefined);
  });

  it('the exported script casts with it', () => {
    const base = { scale: 'CGM', galaxyLabel: 'g', suite: 's', bKpc: 50, rVirKpc: 200, redshift: 0, activeTab: 'spectra' };
    assert.match(buildReproducibleScriptsForContext({ ...base, bTurbKms: 5 }, 'http://x').python, /b_turb_kms=5,/);
    assert.match(buildReproducibleScriptsForContext(base, 'http://x').cli, /"b_turb_kms":0/);
  });
});
