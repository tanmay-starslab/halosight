import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { exportSpectrumFile } from '../../api/client';
import { buildHostedIonSpectra, lineCastKey, mapRustSpectraPayload, type DecodedTngs } from '../../api/coreClient';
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

  it('the FITS and ASCII request carries it', async () => {
    const realFetch = globalThis.fetch;
    const bodies: Array<Record<string, unknown>> = [];
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return new Response('x');
    }) as typeof fetch;
    try {
      const params = { format: 'fits' as const, object: 'o', ion: 'HI', lambda_rest_a: 1215.67, redshift: 0, resolving_power: 2e4, snr: 20, vel_kms: [0], flux: [1] };
      await exportSpectrumFile({ ...params, b_turb_kms: 5 });
      await exportSpectrumFile(params);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(bodies[0].b_turb_kms, 5);
    assert.ok(!('b_turb_kms' in bodies[1]));
  });

  it('a library line narrower than a drawn pixel keeps its equivalent width, and says it is thermal', () => {
    // b = 1.5 km/s at line centre 3 km/s, stored on 1 km/s pixels and drawn on 10 km/s pixels.
    const [n, u0, du] = [3001, -1500, 1];
    const flux = Float64Array.from({ length: n }, (_, i) => Math.exp(-2 * Math.exp(-(((u0 + i * du - 3) / 1.5) ** 2))));
    const want = flux.reduce((sum, f) => sum + (1 - f) * du, 0);
    const controls = { ...store.get().spectraControls, velWindow: 1500, bTurbKms: 5 };
    const decoded: DecodedTngs = { version: 2, vSys: 0, skipped: [], lines: { MgII: { n, u0, du, rest: 2796.35, flux } } };
    const { spectra } = buildHostedIonSpectra({ id: 't', b_kpc: 50 }, decoded, { ions: {}, atomic: {} } as never, controls);
    assert.ok(Math.abs(spectra[0].ewMilliA / ((want / 299792.458) * 2796.35 * 1000) - 1) < 1e-6);
    assert.equal(spectra[0].bTurbKms, 0);
  });
});
