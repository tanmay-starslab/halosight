/**
 * Lines generated on the fly in the Spectra pane (happy-dom, fetch mocked with the contract).
 * `apiLines.json` is 19 rows of a real `GET /api/lines` reply.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { clearLineSpectrumCache } from '../../api/coreClient';
import { CATALOG_OBJECTS, LIBRARY_SIIV_LINE, SPECTRA_LINE_CATALOG } from '../../data/catalog';
import { getIonAtomicLine } from '../../lib/kinematics';
import { findCatalogLine, libraryTags, lineProvenanceText, lineTags, parseLineCatalog, setLineCatalog } from '../../lib/lineCatalog';
import { buildPickerLines, presetLineIds } from '../../lib/lineSelection';
import { getObservatoryState, setObservatoryPreset, setObservedRedshift } from '../../lib/observatories';
import { settingsStore } from '../../state/settingsStore';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import type { IonSpectrum } from '../../types';
import { IonZoomModal } from '../IonZoomModal';
import { SpectraPane } from '../SpectraPane';
import { buildSpectraLatexTable } from '../spectra/caliperExportTools';
import { resolveIonAtomicConstants } from '../VoigtLabModal';

const API_LINES = JSON.parse(readFileSync(resolve('src/test/fixtures/apiLines.json'), 'utf8'));
const parsed = () => parseLineCatalog(API_LINES, [...SPECTRA_LINE_CATALOG, LIBRARY_SIIV_LINE])!;
const byServerId = (id: string) => parsed().lines.find((l) => l.serverId === id)!;
const CGM = CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!;

afterEach(() => setLineCatalog(null));

function spectrum(ionId: string): IonSpectrum {
  const meta = SPECTRA_LINE_CATALOG.find((t) => t.id === ionId)!;
  const flat = new Float32Array([1, 0.5, 1]);
  return {
    ionId, label: meta.label, band: meta.band, wavelengthA: meta.wavelengthA,
    velocity: new Float32Array([-100, 0, 100]), intrinsic: flat, noisy: flat, voigtFit: flat,
    logNTotal: 14, ewMilliA: 50, components: [],
  };
}

describe('line catalog', () => {
  it('matches the server list to the app ids by ion and wavelength, not by id', () => {
    assert.equal(byServerId('OVI_1031').id, 'OVI_1032');
    assert.equal(byServerId('HI_1215').id, 'HI_1216');
    assert.equal(byServerId('MgX_609').id, 'MgX_610');
    assert.equal(byServerId('SiIV_1402').id, 'SiIV_1403');
    // Three O VIII lines within 0.006 A: only the nearest is the app's line.
    assert.deepEqual(
      ['OVIII_18.967', 'OVIII_18.968', 'OVIII_18.972'].map((id) => byServerId(id).id),
      ['OVIII_18.967', 'OVIII_18.97', 'OVIII_18.972'],
    );
    // The app's CII_1335 is the server's CII_1334; the server's CII_1335 is another line.
    assert.equal(byServerId('CII_1334').id, 'CII_1335');
    assert.equal(byServerId('CII_1335').id, 'CII_1335.66');
    const ids = parsed().lines.map((l) => l.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('gives every atomic lookup the values of the line itself, not of a sibling or a neighbor', () => {
    setLineCatalog(parsed());
    assert.equal(getIonAtomicLine('OVI_1037', 1037.6167).fOsc, 0.0658);
    assert.equal(getIonAtomicLine('HI_1025', 1025.7222).fOsc, byServerId('HI_1025').fOsc);
    assert.equal(getIonAtomicLine('CII_1335.66', 1335.6627).fOsc, 0.0128);
    assert.equal(getIonAtomicLine('SII 1259').fOsc, 0.0166);
    // S II 1259.518 is 0.9 A from Si II 1260, whose f is 1.18.
    assert.equal(resolveIonAtomicConstants('SII_1259', 1259.518).fOsc, 0.0166);
    // Lines of the built-in table are untouched.
    assert.equal(getIonAtomicLine('OVI_1032', 1031.9261).fOsc, 0.1325);
    assert.equal(getIonAtomicLine('SiIV_1403', 1402.77).fOsc, 0.254);
    // Hosted Si IV can carry the 1394 id with the 1403 wavelength: the wavelength decides.
    assert.equal(getIonAtomicLine('SiIV_1394', 1402.77).fOsc, 0.254);
    assert.equal(findCatalogLine('OVI', 1100), null);
  });

  it('is null for a reply that is not a line list', () => {
    for (const bad of [null, {}, { lines: [] }, { lines: [{ id: '<b>' }] }]) assert.equal(parseLineCatalog(bad, []), null);
  });

  it('tags rows and never lets a wavelength preset start generating', () => {
    const base = [spectrum('OVI_1032'), spectrum('HI_1216')];
    const opts = { catalog: parsed(), model: 'c23-fg20', blocked: null, fromLibrary: true };
    const rows = buildPickerLines(base, SPECTRA_LINE_CATALOG, opts);
    const row = (id: string, rs = rows) => rs.find((r) => r.id === id)!;
    assert.deepEqual([row('OVI_1032').availability, row('OVI_1032').tag], ['available', 'library']);
    assert.deepEqual([row('NII_1083').availability, row('NII_1083').tag], ['on-the-fly', 'on the fly']);
    assert.equal(row('AlII_1670').availability, 'on-the-fly');
    assert.equal(row('CII_1335.66').availability, 'unavailable');
    assert.match(row('CII_1335.66').reason!, /excited level/);
    assert.equal(row('AlII_1670').note, 'no dust depletion, real gas columns can be much lower');
    assert.deepEqual([row('OVI_1037').note, row('CII_1335.66').note], ['', undefined]);
    const c17 = buildPickerLines(base, SPECTRA_LINE_CATALOG, { ...opts, model: 'c17-fg11' });
    assert.deepEqual([row('NII_1083', c17).availability, row('NII_1083', c17).tag], ['unavailable', 'not in this model']);
    assert.equal(row('OVI_1037', c17).availability, 'on-the-fly');
    const blocked = buildPickerLines(base, SPECTRA_LINE_CATALOG, { ...opts, blocked: 'no cells' });
    assert.ok(blocked.every((r) => r.availability !== 'on-the-fly'));
    assert.deepEqual(presetLineIds('cos-fuv', rows, 0), ['HI_1216']);
    assert.deepEqual(presetLineIds('favorites', rows, 0, ['NII_1083', 'CII_1335.66']), ['NII_1083']);
  });

  it('says where a line comes from in plain words', () => {
    const line = { ionModel: 'c23-fg20', atomicSource: 'Morton 2003', abundanceSource: 'solar_scaled', notes: ['no_dust_depletion'] };
    assert.equal(lineProvenanceText(line), 'on the fly, CLOUDY c23.01 FG20, solar-scaled, Morton 2003, no dust depletion');
    assert.match(lineProvenanceText({ ...line, notes: ['below_chianti_warm_gas'] }), /warm dense gas 0\.7 to 2\.2 dex below CHIANTI$/);
    assert.equal(lineTags({ ...line, abundanceSource: 'tracked' })[0], 'on the fly, CLOUDY c23.01 FG20');
    assert.deepEqual(libraryTags('CLOUDY c17.03 FG11 + Rahmati13 self-shielding (THOR tables)'), ['library, CLOUDY c17.03 FG11, thermal widths', 'library, thermal widths', 'library']);
    assert.deepEqual(libraryTags(undefined), ['library, thermal widths', 'library']);
    assert.deepEqual(lineTags({ ...line, abundanceSource: 'tracked' }, 5), [
      'on the fly, CLOUDY c23.01 FG20, 5 km/s turbulence',
      'on the fly, 5 km/s turbulence',
      'on the fly',
    ]);
  });
});

describe('IonZoomModal curve of growth of a generated line', () => {
  it("draws the line's own f, not the server curve of a blend 0.004 A away", async () => {
    await withDom(async () => {
      setLineCatalog(parsed());
      const realFetch = globalThis.fetch;
      const urls: string[] = [];
      globalThis.fetch = (async (u: unknown) => {
        urls.push(String(u));
        return new Response('', { status: 404 });
      }) as typeof fetch;
      const modal = new IonZoomModal();
      const inner = modal as unknown as { context: unknown; cogDataset: { fOsc: number }; ensureCogDataForActiveIon(): void };
      const line = { ionModel: 'c23-fg20', atomicSource: '', abundanceSource: 'tracked', notes: [] };
      const fOf = (id: string) => {
        const l = parsed().lines.find((x) => x.id === id)!;
        inner.context = { spec: { ...spectrum('OVIII_18.97'), ionId: id, label: l.label, wavelengthA: l.wavelengthA, line } };
        inner.ensureCogDataForActiveIon();
        return inner.cogDataset.fOsc;
      };
      try {
        assert.equal(fOf('OVIII_18.967'), 0.277);
        assert.equal(fOf('OVIII_18.972'), 0.139);
        assert.equal(urls.length, 0);
        assert.equal(fOf('OVIII_18.97'), 0.416);
        assert.match(urls[0], /cog\?ion=OVIII/);
      } finally {
        modal.destroy();
        globalThis.fetch = realFetch;
      }
    });
  });
});

type Inner = {
  spectra: IonSpectrum[];
  lastSource: string;
  lastCastParams: unknown;
  activeHosted: unknown;
  getVisibleSpectra(): IonSpectrum[];
  syncControls(st: unknown): void;
  scheduleCast(): void;
  castUvLsf(st: unknown): string | undefined;
  setStaleLoadingUi(active: boolean): void;
  syncGeneratedLines(debounce?: boolean): void;
};

interface Mock {
  casts: Array<{ url: string; body: any; signal?: AbortSignal | null }>;
  reply: (body: any, signal?: AbortSignal | null) => Response | Promise<Response>;
}

function lineReply(body: any): Response {
  const v = [-100, 0, 100];
  return Response.json({
    source: 'hosted_option_b',
    synthetic: false,
    estimator: { id: 'nearest_cell', reason: 'r' },
    spectra: [],
    line_spectra: body.lines.map((id: string) => {
      const row = API_LINES.lines.find((l: any) => l.id === id);
      return {
        ...row, line_id: id, line_list: 'halosight-v1', ion_model: body.model, atomic_source: row.citation,
        density_source: 'stage_table', abundance_source: row.element === 'S' ? 'solar_scaled' : 'tracked',
        velocity_kms: v, tau: [0, 1, 0], flux_true: [1, 0.4, 1], flux_lsf: [1, 0.5, 1], flux_observed: [1, 0.5, 1],
        flux_err: [0.1, 0.1, 0.1], log10_n_cm2: 13.5, ew_angstrom: 0.02, v_centroid_kms: 0, dv90_kms: 50,
      };
    }),
  });
}

const tick = (ms = 130) => new Promise((r) => setTimeout(r, ms));
const box = (pane: SpectraPane, id: string) => pane.el.querySelector<HTMLInputElement>(`input[data-lp-line="${id}"]`)!;
const status = (pane: SpectraPane) => pane.el.querySelector('[data-lp="status"]')!.textContent;
const shown = (inner: Inner) => inner.getVisibleSpectra().map((s) => s.ionId);
const FRAME = [[0, 1, 0], [-1, 0, 0], [0, 0, 1]];

async function withLibraryPane(fn: (pane: SpectraPane, inner: Inner, mock: Mock) => Promise<void>, catalog = parsed()): Promise<void> {
  await withDom(async ({ document }) => {
    const realFetch = globalThis.fetch;
    const before = { controls: { ...store.get().spectraControls }, object: store.get().activeObject };
    const mock: Mock = { casts: [], reply: lineReply };
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('manifest_v2.json')) {
        return Response.json({
          schema: 'tng50-viz/2', order: 'x-fastest', encoding: { type: 'log10-u8', empty: 0, q_min: 1, q_max: 255 },
          galaxy: { subhalo_id: 488530, redshift: 0, snapshot: 99 }, frame: { rows: FRAME },
          levels: { L0: { half_kpc: 300, n: 4, voxel_kpc: 150 } }, gas: { levels: ['L0'], fields: {} },
        });
      }
      if (url.includes('raycast') || url.includes('/ray/cast')) {
        const body = JSON.parse(String(init?.body));
        mock.casts.push({ url, body, signal: init?.signal });
        return mock.reply(body, init?.signal);
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;
    store.selectObject(CGM);
    setLineCatalog(catalog);
    const pane = new SpectraPane({ deferInitialCast: true });
    document.body.appendChild(pane.el);
    const inner = pane as unknown as Inner;
    inner.spectra = [spectrum('HI_1216'), spectrum('OVI_1032')];
    inner.lastSource = 'hf-cloud';
    inner.lastCastParams = { engineMode: 'hf-cloud', object: CGM, ray: store.get().ray, controls: store.get().spectraControls, rayEndpoints: null };
    inner.activeHosted = {
      sid: 's1', bKpc: 30, azimuthDeg: 0, inclinationDeg: 0, orientation: 'random', vSys: 0, totalComponents: 0, catalogSize: 1,
      sightlineIndex: 0, entryIds: ['s1'], entries: [{ id: 's1', b_kpc: 30, p0: [10, 20, -200], p1: [10, 20, 200] }],
      provenanceLabel: 'Library', cacheStatus: 'HIT', componentsByIonId: {},
    };
    inner.syncControls(store.get());
    try {
      await fn(pane, inner, mock);
    } finally {
      pane.destroy();
      clearLineSpectrumCache();
      globalThis.fetch = realFetch;
      store.selectObject(before.object);
      store.updateSpectraControls({ ...before.controls, selectedLineIds: null });
    }
  });
}

describe('SpectraPane lines on the fly', () => {
  it('requests a picked line on the library ray in the cell frame with the instrument settings, and draws it', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      assert.equal(status(pane), 'All 2 shown');
      box(pane, 'OVI_1032').click();
      box(pane, 'SII_1259').click();
      assert.equal(status(pane), 'Generating 1');
      assert.deepEqual(shown(inner), ['OVI_1032'], 'what is drawn stays while the line is generated');
      await tick();
      assert.equal(mock.casts.length, 1);
      const { url, body } = mock.casts[0];
      assert.match(url, /\/api\/hosted\/raycast$/);
      assert.deepEqual(body.lines, ['SII_1259']);
      assert.equal(body.object_id, 'cgm-488530');
      assert.deepEqual([body.p0, body.p1], [[20, -10, 200], [20, -10, -200]], 'rotated by frame.rows and swapped to the library velocity sign');
      const c = store.get().spectraControls;
      assert.equal(body.synthesis.resolving_power, c.rUV);
      assert.equal(body.synthesis.snr, c.snr);
      assert.equal(body.model, pane.getSelectedCloudyModel());
      assert.deepEqual(shown(inner), ['OVI_1032', 'SII_1259']);
      assert.equal(status(pane), '2 shown');
      const spec = inner.spectra.find((s) => s.ionId === 'SII_1259')!;
      assert.equal(spec.line!.abundanceSource, 'solar_scaled');
      assert.equal(spec.atom!.f, 0.0166);
      const latex = buildSpectraLatexTable(store.get(), inner.spectra, null, () => 10);
      assert.match(latex, /% SII 1259: on the fly, .*solar-scaled, Morton 2003/);
      assert.equal(spec.estimator, 'nearest_cell');
      assert.match(latex, /% Sightline estimator: nearest_cell/);
    });
  });

  it('keeps a generated line for its ray and settings, and generates it again when a setting changes', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      box(pane, 'NII_1083').click();
      await tick();
      box(pane, 'NII_1083').click();
      assert.deepEqual(shown(inner), ['HI_1216', 'OVI_1032']);
      box(pane, 'NII_1083').click();
      assert.deepEqual(shown(inner), ['NII_1083'], 'drawn from the cache at once');
      await tick();
      assert.equal(mock.casts.length, 1);
      pane.setSelectedCloudyModel('c17-fg11');
      assert.equal(box(pane, 'NII_1083').checked, true, 'the pick is kept');
      assert.deepEqual(shown(inner), ['HI_1216', 'OVI_1032'], 'c17 has no N II');
      pane.setSelectedCloudyModel('c23-fg20');
      assert.deepEqual(shown(inner), ['NII_1083']);
      assert.equal(mock.casts.length, 1);
    });
  });

  it('asks by the server id, and again for another model or S/N', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      box(pane, 'MgX_610').click();
      await tick();
      assert.deepEqual(mock.casts[0].body.lines, ['MgX_609']);
      assert.deepEqual(shown(inner), ['MgX_610']);
      box(pane, 'MgX_610').click();
      box(pane, 'OVI_1037').click();
      await tick();
      pane.setSelectedCloudyModel('c17-fg11');
      await tick();
      pane.setSelectedCloudyModel('c23-fg20');
      assert.deepEqual(mock.casts.slice(1).map((c) => c.body.model), ['c23-fg20', 'c17-fg11']);
      assert.equal(inner.spectra.find((x) => x.ionId === 'OVI_1037')!.line!.ionModel, 'c23-fg20');
    });
  });

  it('cancels: the request is aborted and the line unpicked', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      mock.reply = (_b, signal) =>
        new Promise((_res, rej) => signal!.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError'))));
      box(pane, 'OVI_1032').click();
      box(pane, 'NII_1083').click();
      await tick();
      const clear = pane.el.querySelector<HTMLButtonElement>('[data-lp="clear"]')!;
      assert.equal(clear.textContent, 'Cancel');
      clear.click();
      await tick(10);
      assert.equal(mock.casts[0].signal!.aborted, true);
      assert.deepEqual(store.get().spectraControls.selectedLineIds, ['OVI_1032']);
      assert.equal(clear.textContent, 'Show all');
      assert.equal(pane.el.querySelector<HTMLElement>('[data-spectra-retry-bar]')!.hidden, true);
      assert.deepEqual(shown(inner), ['OVI_1032']);
    });
  });

  it('keeps saying it is generating after the cast that asked for the line is drawn', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      mock.reply = (_b, signal) =>
        new Promise((_res, rej) => signal!.addEventListener('abort', () => rej(new DOMException('Aborted', 'AbortError'))));
      box(pane, 'NII_1083').click();
      await tick();
      // The end of castRay.
      inner.setStaleLoadingUi(false);
      inner.syncGeneratedLines(false);
      const pill = pane.el.querySelector<HTMLElement>('[data-slot="spectra-computing-pill"]')!;
      assert.equal(pill.hidden, false);
      assert.match(pill.textContent!, /Generating N II 1083/);
      assert.equal(mock.casts.length, 1);
    });
  });

  it("shows the server's reason once when a line cannot be generated, and draws no stand-in", async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      mock.reply = () => Response.json({ available: false, fallback_reason: 'No gas bundle is published for cgm-488530', error: 'x' }, { status: 404 });
      box(pane, 'NII_1083').click();
      await tick();
      const bar = pane.el.querySelector<HTMLElement>('[data-spectra-retry-bar]')!;
      assert.equal(bar.hidden, false);
      assert.match(bar.textContent!, /N II 1083 not generated: No gas bundle is published for cgm-488530/);
      assert.deepEqual(shown(inner), ['HI_1216', 'OVI_1032']);
      assert.equal(status(pane), 'None here, all 2 shown');
      await tick();
      assert.equal(mock.casts.length, 1, 'not retried on its own');
    });
  });

  it('says how much of the ray the gas cells cover', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      mock.reply = async (b) =>
        Response.json({ ...(await lineReply(b).json()), coverage: { partial_coverage: true, coverage_fraction: 0.238 } });
      box(pane, 'SII_1259').click();
      await tick();
      const line = inner.spectra.find((s) => s.ionId === 'SII_1259')!.line!;
      assert.equal(lineTags(line)[0], 'on the fly, CLOUDY c23.01 FG20, solar-scaled, cells on 24% of the ray');
    });
  });

  it('asks for no LSF with null, which the server accepts, not 0, which it refuses', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      inner.scheduleCast = () => {};
      const before = settingsStore.get().lsfMode;
      settingsStore.update({ lsfMode: 'none' });
      try {
        box(pane, 'NII_1083').click();
        await tick();
        const s = mock.casts.at(-1)!.body.synthesis;
        assert.deepEqual([s.resolving_power, s.resolving_power_euv, s.resolving_power_xray], [null, null, null]);
      } finally {
        settingsStore.update({ lsfMode: before });
      }
    });
  });

  it('gives a line beside library panels their Gaussian R, not a stored COS LSF the label does not show', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      const preset = getObservatoryState().presetId;
      inner.scheduleCast = () => {};
      setObservatoryPreset('hst-cos');
      store.updateSpectraControls({ uvLsf: 'cos_g130m_lp4' });
      try {
        assert.equal(inner.castUvLsf(store.get()), 'cos_g130m_lp4', 'a COS LSF is stored');
        box(pane, 'NII_1083').click();
        await tick();
        assert.equal(mock.casts.at(-1)!.body.synthesis.lsf, undefined);
      } finally {
        store.updateSpectraControls({ uvLsf: undefined });
        setObservatoryPreset(preset);
      }
    });
  });

  it('generates a live-cast line again when the redshift moves it in the COS grating', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      const { presetId, zObs } = getObservatoryState();
      let recasts = 0;
      inner.scheduleCast = () => { recasts++; };
      setObservatoryPreset('hst-cos');
      store.updateSpectraControls({ uvLsf: 'cos_g130m_lp4' });
      Object.assign(inner, { lastSource: 'rust-local', lastServerSource: 'hosted_option_b', activeHosted: null });
      try {
        box(pane, 'SII_1259').click();
        await tick();
        const first = mock.casts.at(-1)!.body.synthesis;
        assert.equal(first.lsf, 'cos_g130m_lp4');
        assert.equal(pane.getActiveSpectra().find((s) => s.ionId === 'SII_1259')?.lsf?.cos, 'cos_g130m_lp4');
        const n = mock.casts.length;
        recasts = 0;
        setObservedRedshift(0.05);
        assert.equal(recasts, 1, 'the whole ray is cast again, not only the added line');
        (inner as unknown as { syncGeneratedLines(): void }).syncGeneratedLines(); // the end of that cast
        await tick();
        assert.equal(mock.casts.length, n + 1);
        assert.equal(mock.casts.at(-1)!.body.synthesis.redshift, 0.05);
      } finally {
        store.updateSpectraControls({ uvLsf: undefined });
        setObservedRedshift(zObs);
        setObservatoryPreset(presetId);
      }
    });
  });

  it('offers no line on objects that publish no gas cells: cosmic-web volumes and DREAMS', async () => {
    await withLibraryPane(async (pane, inner) => {
      const all = JSON.parse(readFileSync(resolve('src/data/catalog_901.json'), 'utf8')) as Array<typeof CGM>;
      const without = all.filter((o) => o.scale === 'IGM' || o.id.startsWith('cgm-dreams_'));
      assert.equal(without.length, 18);
      for (const object of without) {
        Object.assign(inner.lastCastParams as object, { object });
        inner.syncControls(store.get());
        const row = pane.el.querySelector('[data-lp-row="NII_1083"]')!;
        assert.equal(row.querySelector('input')!.disabled, true, object.id);
        assert.equal(row.querySelector('.line-picker-tag')!.textContent, 'not on this ray');
        assert.equal(row.querySelector('label')!.dataset.tooltip, 'No gas cells are published for this object');
      }
    });
  });

  it('refuses a reply that is not from gas cells', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      mock.reply = async (b) => Response.json({ ...(await lineReply(b).json()), source: 'rust-object-local', synthetic: true });
      box(pane, 'NII_1083').click();
      await tick();
      assert.match(pane.el.querySelector('[data-spectra-retry-bar]')!.textContent!, /no gas cells/);
      assert.ok(inner.spectra.every((s) => !s.line));
    });
  });

  it('keeps the built-in list with a server that has no /api/lines', async () => {
    await withLibraryPane(async (pane, inner, mock) => {
      assert.equal(pane.el.querySelectorAll('input[data-lp-line]').length, 18);
      assert.equal(box(pane, 'MgX_610').disabled, true);
      assert.doesNotMatch(pane.el.querySelector('[data-lp="list"]')!.textContent!, /library|on the fly/);
      box(pane, 'OVI_1032').click();
      await tick();
      assert.deepEqual(shown(inner), ['OVI_1032']);
      assert.equal(mock.casts.length, 0);
    }, null as never);
  });
});
