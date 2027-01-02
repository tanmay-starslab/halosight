import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { exportSpectrumFile } from '../../api/client';
import {
  buildHostedIonSpectra,
  fetchCellAttribution,
  lineCastKey,
  mapRustSpectraPayload,
  type DecodedTngs,
} from '../../api/coreClient';
import { buildReproducibleScriptsForContext } from '../../components/ExportModal';
import { exportSpectraCsvDownload } from '../../components/spectra/caliperExportTools';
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
    const rayEnds = { p0: [0, 50, -200], p1: [0, 50, 200] };
    const base = { scale: 'CGM', galaxyLabel: 'g', suite: 's', bKpc: 50, rVirKpc: 200, redshift: 0, activeTab: 'spectra', rayEnds };
    assert.match(buildReproducibleScriptsForContext({ ...base, bTurbKms: 5 }, 'http://x').python, /b_turb_kms=5,/);
    assert.match(buildReproducibleScriptsForContext(base, 'http://x').cli, /"estimator":"auto".*"b_turb_kms":0/);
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
      await exportSpectrumFile({ ...params, b_turb_kms: 5, lsf: 'cos_g130m_lp4' });
      await exportSpectrumFile(params);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(bodies[0].b_turb_kms, 5);
    assert.equal(bodies[0].lsf, 'cos_g130m_lp4', 'else the file says R for a spectrum made with the COS table');
    assert.ok(!('b_turb_kms' in bodies[1]) && !('lsf' in bodies[1]));
  });

  it('the optical depth of a window is asked for again when the turbulence changes', async () => {
    const st = store.get();
    const realFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return Response.json({ attribution: { v_lo_kms: -30, v_hi_kms: 30, tau_total: 1, cells: [] } });
    }) as typeof fetch;
    try {
      const ask = (bTurbKms: number) =>
        fetchCellAttribution({
          object: st.activeObject, ray: st.ray, controls: { ...st.spectraControls, bTurbKms },
          engineMode: 'rust-local', ion: 'OVI', vLoKms: -30, vHiKms: 30,
        });
      await ask(0);
      await ask(0);
      assert.equal(calls, 1);
      await ask(5);
      assert.equal(calls, 2);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('the spectra CSV names the turbulence and the estimator in matching columns', async () => {
    let csv: Blob | null = null;
    const realCreate = URL.createObjectURL;
    URL.createObjectURL = ((b: Blob) => {
      csv = b;
      throw new Error('stop before the download');
    }) as typeof URL.createObjectURL;
    try {
      const spec = {
        ...mapRustSpectraPayload([{ name: 'OVI', velocity_kms: [0], flux_true: [1], flux_observed: [1], b_turb_kms: 5 }])[0],
        estimator: 'kernel_integral',
        lsf: { r: 18000 },
      };
      const source = {
        sightline: 'rand_b050_a084_s17452',
        bKpc: 49.522,
        ends: { p0: [1, 2, 3], p1: [4, 5, 6] },
        provenance: 'Library',
        ionModel: 'CLOUDY FG11',
        zObs: 0.2,
      };
      assert.throws(() => exportSpectraCsvDownload(store.get(), [spec], () => ({}) as never, source), /stop before/);
    } finally {
      URL.createObjectURL = realCreate;
    }
    const lines = (await csv!.text()).split('\n');
    const about = lines.filter((l) => l.startsWith('#')).join('\n');
    for (const said of ['rand_b050_a084_s17452', 'b = 49.52 kpc', '(1.00 2.00 3.00) to (4.00 5.00 6.00)', 'S/N', 'R: UV 18000.', 'CLOUDY FG11']) {
      assert.ok(about.includes(said), `${said} missing in ${about}`);
    }
    const [head, first] = lines.filter((l) => !l.startsWith('#')).map((l) => l.split(','));
    assert.equal(first.length, head.length);
    assert.ok(head.includes('flux_err'));
    assert.deepEqual([first[head.indexOf('b_turb_kms')], first[head.indexOf('estimator')]], ['5', 'kernel_integral']);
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

  it('noise of a library spectrum is not cut, so its mean stays on the continuum (row 31)', () => {
    const n = 3001;
    const decoded: DecodedTngs = {
      version: 2, vSys: 0, skipped: [],
      lines: { MgII: { n, u0: -1500, du: 1, rest: 2796.35, flux: new Float64Array(n).fill(1) } },
    };
    const controls = { ...store.get().spectraControls, velWindow: 1500, snr: 2 };
    const { noisy, fluxErr } = buildHostedIonSpectra({ id: 't', b_kpc: 50 }, decoded, { ions: {}, atomic: {} } as never, controls).spectra[0];
    assert.ok(Math.max(...noisy) > 1.5, 'beyond the old cut at 1.35');
    const mean = noisy.reduce((a, f) => a + f, 0) / noisy.length;
    assert.ok(Math.abs(mean - 1) < (4 * fluxErr![0]) / Math.sqrt(noisy.length), `mean ${mean}`);
  });
});
