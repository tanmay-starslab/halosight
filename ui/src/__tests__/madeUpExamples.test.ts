/** Values that are not data say so in the window and in every export, and an unknown R200c or R is left out. */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BayesianAbsorberModal, nameExampleAbsorber, type AbsorberPreset } from '../components/BayesianAbsorberModal';
import { buildReproducibleScriptsForContext, instrumentText, r200cText } from '../components/ExportModal';
import {
  buildMergerHistoryMergersCsv,
  buildMergerHistoryMpbCsv,
  MergerHistoryModal,
  nameExampleTree,
} from '../components/MergerHistoryModal';
import { MockSpsModal, nameSpsExampleExport } from '../components/MockSpsModal';
import { ScaleLadderModal } from '../components/ScaleLadderModal';
import {
  broadcastUpstreamSedHandOff,
  serializeUpstreamSedCsv,
  serializeUpstreamSedLatex,
  serializeUpstreamSedProvenanceJson,
  UpstreamSedWorkbenchModal,
  withScriptNote,
  type UpstreamSedRunResponse,
} from '../components/UpstreamSedWorkbenchModal';
import { buildCombinedPythonScript, buildDemoCosSpectrum, buildPipelineCsv, buildPipelineLatex } from '../components/UpstreamSpecPipelineModal';
import { NATIVE_BENCHMARK_GALAXY } from '../data/catalog';
import { objectR200cKpc } from '../lib/objectFilter';
import { setObservatoryPreset, setObservedRedshift } from '../lib/observatories';
import { buildExportContext } from '../lib/sessionBundleDispatcher';
import { settingsStore } from '../state/settingsStore';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import type { AssemblyHistory } from '../api/client';
import type { CosmicObject, IonSpectrum } from '../types';

const REAL_NAMES = /FIRE-?2|TNG|JWST|JADES|CEERS|NIRSpec|QSO|HST|COS|KODIAQ|Prochaska|488530|342447/i;

const tree = {
  meta: { source_kind: 'demo_sublink', sim_name: 'Demo TNG50-1', subhalo_id: 488530, n_snaps: 1 },
  mpb: [{ snap_num: 99, redshift: 0, lookback_gyr: 0, subfind_id: 488530 }],
  dag_nodes: [{ node_id: 1, subfind_id: 488530 }],
  dag_edges: [],
  mergers: [{ merger_id: 1, snap_num: 50, redshift: 1, t_lb_gyr: 8, progenitor_subfind_id: 488531 }],
} as unknown as AssemblyHistory;

const fit = {
  engine: 'prospector', engine_mode: 'analytical_preview', engine_version: null, sampler_used: 'emcee', sampler_version: null,
  provenance_note: '', data_kind: 'photometry', n_points: 1, n_samples: 1, chi2: 1, reduced_chi2: 1, dof: 1, bic: 1, log_evidence: null,
  best_fit: { z: 1, log_mstar: 9, av_mag: 1, log_age_gyr: 0, log_z_zsun: 0, sfr_msun_yr: 1, m_uv: -20 },
  sed_curve: [], obs_residuals: [], posterior_summary: [], corner_marginals: { params: [], hist_1d: {}, pairs_2d: [] },
  reproducible_script: '#!/usr/bin/env python3\nprint(1)\n', bibtex: '',
} as unknown as UpstreamSedRunResponse;

const imported = (over: Partial<CosmicObject>): CosmicObject => ({ ...NATIVE_BENCHMARK_GALAXY, id: 'native-x', hdf5Path: '/x.hdf5', ...over });

describe('examples are named as examples', () => {
  it('mock image galaxies: menu, table label and exports', async () => {
    await withDom(() => {
      const modal = new MockSpsModal({});
      const options = [...modal.el.querySelectorAll('[data-slot="preset-select"] option')].map((o) => o.textContent ?? '');
      assert.equal(options.filter((o) => o.startsWith('Computed example: ')).length, 4);
      assert.doesNotMatch(options.join(), REAL_NAMES);
    });
    const csv = nameSpsExampleExport('fire2_spiral', 'csv', 'cgs_mock_sps_fire2_spiral_jwst_nircam.csv', 'r_kpc\n1\n');
    assert.equal(csv.filename, 'cgs_mock_sps_computed_example_spiral_disk_jwst_nircam.csv');
    assert.equal(csv.content, '# Computed example: spiral disk, not simulation or telescope data\nr_kpc\n1\n');
    const tex = nameSpsExampleExport('fire2_spiral', 'latex', 'x.tex', '\\tablecomments{Model: Model: FIRE-2 Star-Forming Spiral (z = 0.05), $z=0.050$, $R_e$}\n');
    assert.match(tex.content, /\\tablecomments\{Computed example: spiral disk, not simulation or telescope data, \$z=0\.050\$, \$R_e\$\}/);
    assert.doesNotMatch(tex.content, REAL_NAMES);
    assert.deepEqual(nameSpsExampleExport('active', 'csv', 'a.csv', 'b'), { filename: 'a.csv', content: 'b' });
  });

  it('mock image window: own label instead of the server\'s, and no hand-typed metallicity tracks', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      const bins = [{ dn4000: 1.2 }];
      globalThis.fetch = (async (url: unknown) =>
        new Response(JSON.stringify(String(url).includes('/mock-image')
          ? { preset_id: 'tng50_elliptical', preset_label: 'Model: TNG50 Quenched Elliptical (z = 0.10)', radial_bins: bins, spaxels: [], indices_attenuated: { mg_fe_prime: 1, hbeta: 2 } }
          : {}))) as typeof fetch;
      try {
        const modal = new MockSpsModal({});
        document.body.appendChild(modal.el);
        const texts: string[] = [];
        const canvas = modal.el.querySelector<HTMLCanvasElement>('[data-canvas="mgfe"]')!;
        const ctx = canvas.getContext('2d')!;
        Object.assign(ctx, { fillText: (t: string) => texts.push(t) });
        (canvas as unknown as { getContext: () => unknown }).getContext = () => ctx;
        modal.open();
        await new Promise((r) => setTimeout(r, 150));
        modal.el.querySelector<HTMLElement>('[data-tab="kauffmann"]')!.click();
        await new Promise((r) => setTimeout(r, 60));
        assert.ok(texts.length > 0, 'the plane is drawn');
        assert.ok(!texts.some((t) => t.includes('[Fe/H]=')), texts.join());
        assert.match(modal.el.textContent ?? '', /Computed example: elliptical, not simulation or telescope data/);
        assert.doesNotMatch(modal.el.textContent ?? '', /TNG50/);
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('mock image window: the spiral the server draws for a demo without stars is not called PartType4 stars', async () => {
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      let own = false;
      globalThis.fetch = (async (url: unknown) =>
        new Response(JSON.stringify(String(url).includes('/mock-image')
          ? { preset_id: 'active', preset_label: 'Active Snapshot PartType4 Stars', used_active_snapshot: own, radial_bins: [], spaxels: [] }
          : {}))) as typeof fetch;
      try {
        const modal = new MockSpsModal({});
        const shown = () => (modal as unknown as { data: { preset_id: string; preset_label: string } }).data;
        await (modal as unknown as { refreshMockImage: () => Promise<void> }).refreshMockImage();
        assert.equal(shown().preset_label, 'Computed example: spiral disk');
        const tex = nameSpsExampleExport(shown().preset_id, 'latex', 'cgs_mock_sps_active_jwst_nircam.tex', '\\tablecomments{Model: Active Snapshot PartType4 Stars, $z=0.050$}\n');
        assert.equal(tex.filename, 'cgs_mock_sps_computed_example_spiral_disk_jwst_nircam.tex');
        assert.doesNotMatch(tex.content, /PartType4/);
        own = true;
        await (modal as unknown as { refreshMockImage: () => Promise<void> }).refreshMockImage();
        assert.equal(shown().preset_label, 'Active Snapshot PartType4 Stars', 'the stars of a file keep their name');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('computed merger trees carry no simulation name and no catalogue id', async () => {
    const named = nameExampleTree(tree, 'mw_starforming');
    const csv = buildMergerHistoryMpbCsv(named) + buildMergerHistoryMergersCsv(named);
    assert.match(csv, /Computed example: star-forming disk,,demo_sublink,99/);
    assert.doesNotMatch(csv, /TNG|48853/);
    const real = { ...tree, meta: { ...tree.meta, source_kind: 'sublink_hdf5' } };
    assert.equal(nameExampleTree(real, 'custom'), real);
    await withDom(() => {
      const modal = new MergerHistoryModal();
      const buttons = [...modal.el.querySelectorAll<HTMLElement>('[data-mh-preset]')];
      assert.deepEqual(buttons.map((b) => b.textContent), ['Example: disk', 'Example: elliptical', 'Example: cluster']);
      for (const b of buttons) assert.doesNotMatch(b.dataset.tooltip ?? '', REAL_NAMES);
      modal.destroy();
    });
  });

  it('SED examples: buttons, result, every export and the hand-off', async () => {
    const note = 'Example photometry, not observed';
    const res = { ...fit, input_note: note };
    assert.ok(serializeUpstreamSedCsv(res).includes(`# ${note}\n`));
    assert.ok(serializeUpstreamSedLatex(res).includes(`${note}.}`));
    assert.equal(JSON.parse(serializeUpstreamSedProvenanceJson(res)).input_note, note);
    assert.equal(broadcastUpstreamSedHandOff(res, []).input_note, note);
    assert.equal(withScriptNote(res), `#!/usr/bin/env python3\n# ${note}\nprint(1)\n`);
    assert.equal(withScriptNote(fit), fit.reproducible_script);
    await withDom(async () => {
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async (url: unknown) =>
        new Response(JSON.stringify(String(url).includes('/run') ? fit : { packages: [], samplers_available: [] }))) as typeof fetch;
      try {
        const modal = new UpstreamSedWorkbenchModal();
        const shown = () => (modal as unknown as { result: UpstreamSedRunResponse | null }).result?.input_note;
        modal.open();
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(shown(), note);
        for (const b of modal.el.querySelectorAll<HTMLElement>('.used-preset-btn')) {
          assert.match(b.textContent ?? '', /^(Computed example|Example): /);
          assert.doesNotMatch(`${b.textContent} ${b.dataset.tooltip}`, REAL_NAMES);
        }
        modal.close();
        modal.openWithEngine('galapy', { points: [{ label: 'a', wave_um: 1, flux_ujy: 1, err_ujy: 1, snr: 1 }, { label: 'b', wave_um: 2, flux_ujy: 1, err_ujy: 1, snr: 1 }] });
        await new Promise((r) => setTimeout(r, 30));
        assert.equal(shown(), null, 'points from elsewhere are not the example');
        modal.el.querySelector<HTMLElement>('[data-preset="jades_z7"]')!.click();
        assert.equal((modal as unknown as { fittedPoints: unknown[] }).fittedPoints.length, 2, 'a hand-off sends the points that were fitted');
        modal.destroy();
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  it('the computed spectrum names no telescope, in the window and in the files', () => {
    const spec = buildDemoCosSpectrum();
    assert.doesNotMatch(JSON.stringify(spec.metadata), REAL_NAMES);
    assert.ok(buildPipelineCsv(spec, null).startsWith('# Computed example, not observed\nwave_a,'));
    assert.match(buildPipelineLatex(spec, {}), /The spectrum is a computed example, not observed\.\}/);
    assert.match(buildCombinedPythonScript(spec, {}), /a computed example, not observed/);
    const own = { ...spec, metadata: { ...spec.metadata, format: 'csv', filename: 'mine.csv' } };
    assert.ok(buildPipelineCsv(own, null).startsWith('wave_a,'));
    assert.doesNotMatch(buildPipelineLatex(own, {}) + buildCombinedPythonScript(own, {}), /computed example/);
  });

  it('absorber presets that no survey measured', async () => {
    for (const id of ['cos_halos_lls', 'cos_halos_ovi_multiphase', 'ccc_metal_poor_plls', 'highz_kodiaq_metal']) {
      const p = nameExampleAbsorber({ id, name: 'COS-Halos Cool LLS', short_label: 'COS-Halos LLS', description: 'Cool.', literature_ref: 'Prochaska et al.', redshift: 0.22 } as AbsorberPreset);
      assert.match(p.name, /^Example: .* \(z = 0\.22\), not observed$/);
      assert.doesNotMatch(`${p.name} ${p.short_label} ${p.description} ${p.literature_ref}`, REAL_NAMES);
    }
    const other = { id: 'mine', name: 'Mine' } as AbsorberPreset;
    assert.equal(nameExampleAbsorber(other), other);
    await withDom(() => {
      const modal = new BayesianAbsorberModal({ getActiveSpectra: () => [] });
      const inner = modal as unknown as {
        requestName: () => string; importFromActiveSightline: () => void; observations: { log_n: number }[];
      };
      inner.importFromActiveSightline();
      assert.equal(inner.requestName(), 'Example: Cool LLS (z = 0.22), not observed', 'an empty sightline does not lend its name to the example');
      inner.observations[0].log_n = 16;
      assert.equal(inner.requestName(), 'Edited constraints, started from Example: Cool LLS');
      modal.destroy();
    });
  });

  it('the scale ladder drawing says Schematic', async () => {
    await withDom(() => {
      const modal = new ScaleLadderModal({} as never);
      const texts: string[] = [];
      const canvas = modal.el.querySelector<HTMLCanvasElement>('[data-slot="viewport-canvas"]')!;
      const ctx = canvas.getContext('2d')!;
      Object.assign(ctx, { fillText: (t: string) => texts.push(t) });
      (canvas as unknown as { getContext: () => unknown }).getContext = () => ctx;
      modal.open();
      (modal as unknown as { drawViewport: () => void }).drawViewport();
      assert.ok(texts.includes('Schematic, not data'), texts.join());
      modal.close();
    });
  });
});

describe('exports state R200c and R only when they are known', () => {
  it('R200c is in kpc for every unit, and a box has none', () => {
    assert.equal(objectR200cKpc({ scale: 'ICM', r200c: 1500 }), 1500);
    for (const o of [{ scale: 'IGM', r200c: 18382 }, { scale: 'CGM', r200c: 0 }, { scale: 'CGM' }] as const) assert.ok(Number.isNaN(objectR200cKpc(o)));
    assert.equal(r200cText({ rVirKpc: NaN }), '');
    assert.match(r200cText({ rVirKpc: 210 }), /R200c = 210 kpc/);
  });

  it('the export context gives the R of the drawn bands', async () => {
    await withDom(() => {
      setObservatoryPreset('hst-cos');
      setObservedRedshift(0);
      const spectra = [
        { ionId: 'OVII', band: 'X-ray', wavelengthA: 21.6 },
        { ionId: 'OVI', band: 'UV', wavelengthA: 1031.9 },
      ] as IonSpectrum[];
      const host = {
        spectra: {
          el: {}, getShownIonModel: () => 'm', getActiveSpectra: () => spectra,
          getCastEnds: () => ({ p0: [0, 0, -50], p1: [0, 0, 50] }),
        },
        getActiveRightTab: () => 'spectra',
      };
      const context = (obj: CosmicObject) => {
        store.selectObject(obj);
        store.updateSpectraControls({ rUV: 18000, rXray: 1200, snr: 25, bandFilter: 'ALL', selectedLineIds: undefined, uvLsf: undefined });
        return buildExportContext(host as never);
      };
      const mpc = context(imported({ scale: 'ICM', unit: 'Mpc', boxSize: 6, r200c: 1500 }));
      assert.equal(mpc.rVirKpc, 1500);
      assert.equal(instrumentText(mpc), '\u2003R (X-ray) = 1,200, R (UV) = 18,000\u2003S/N = 25');
      const { python, cli } = buildReproducibleScriptsForContext(mpc, 'http://localhost');
      assert.match(cli, /"resolving_power":18000,"resolving_power_euv":\d+,"resolving_power_xray":1200/);
      assert.match(python, /another resolution for some of these lines/);

      spectra.pop();
      const xray = context(imported({ scale: 'IGM', unit: 'Mpc', boxSize: 6, r200c: 3000 }));
      assert.ok(Number.isNaN(xray.rVirKpc));
      assert.equal(instrumentText(xray), '\u2003R (X-ray) = 1,200\u2003S/N = 25');
      assert.match(buildReproducibleScriptsForContext(xray, 'http://localhost').python, /resolving_power=1200\.0/);

      settingsStore.update({ lsfMode: 'none' });
      const off = context(imported({}));
      assert.equal(instrumentText(off), '\u2003no LSF\u2003S/N = 25');
      assert.match(buildReproducibleScriptsForContext(off, 'http://localhost').python, /resolving_power=None/);
      settingsStore.update({ lsfMode: 'instrument' });

      // A loaded spectrum over a stored ray: the ray's b is still known, the R and S/N of the sliders are not the spectrum's.
      Object.assign(host.spectra, { getCastEnds: () => null, getDrawnImpactKpc: () => 47 });
      assert.equal(instrumentText(context(imported({}))), '');
      spectra[0].bTurbKms = 0;
      assert.equal(instrumentText(context(imported({}))), '\u2003R (X-ray) = 1,200\u2003S/N = 25', 'a stored ray without end points');

      spectra.length = 0;
      assert.equal(instrumentText(context(imported({}))), '');
    });
  });
});
