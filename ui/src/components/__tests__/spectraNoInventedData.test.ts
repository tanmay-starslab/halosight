/** A failed cast leaves no spectrum on screen or in a file, whatever was drawn before (UI log rows 3, 4, 36). */
import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { CATALOG_OBJECTS, SPECTRA_LINE_CATALOG } from '../../data/catalog';
import { settingsStore } from '../../state/settingsStore';
import { store } from '../../state/store';
import { readViewParams } from '../../state/viewLink';
import { withDom } from '../../test/domHarness';
import type { IonSpectrum } from '../../types';
import { SpectraPane, stepR } from '../SpectraPane';
import { absorbsOutsideWindow, columnLabels } from '../spectra/columnLabel';
import { StatusBar } from '../StatusBar';
import { Viewport3D } from '../Viewport3D';
import { rayFromStudioAngles } from '../../api/coreClient';
import { CAST_LINE_EVENT } from '../../lib/customRays';
import { getObservatoryState, setObservatoryPreset } from '../../lib/observatories';
import { buildExportContext } from '../../lib/sessionBundleDispatcher';
import { instrumentText } from '../ExportModal';
import { spectraFileHeader } from '../spectra/caliperExportTools';

const CGM = CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530')!;
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function spectrum(ionId: string): IonSpectrum {
  const meta = SPECTRA_LINE_CATALOG.find((t) => t.id === ionId)!;
  const flat = new Float32Array([1, 0.5, 1]);
  return {
    ionId, label: meta.label, band: meta.band, wavelengthA: meta.wavelengthA,
    velocity: new Float32Array([-100, 0, 100]), intrinsic: flat, noisy: flat, voigtFit: flat,
    logNTotal: 14, ewMilliA: 50, components: [],
  };
}

type Inner = {
  spectra: IonSpectrum[];
  activeHosted: unknown;
  lastCastParams: unknown;
  serverWatchTimer: number | null;
};

async function withPane(fn: (pane: SpectraPane, inner: Inner, doc: Document) => Promise<void>): Promise<void> {
  await withDom(async ({ document }) => {
    store.selectObject(CGM);
    const pane = new SpectraPane({ deferInitialCast: true });
    document.body.appendChild(pane.el);
    const inner = pane as unknown as Inner;
    inner.spectra = [spectrum('HI_1216'), spectrum('OVI_1032')];
    try {
      await fn(pane, inner, document as unknown as Document);
    } finally {
      pane.destroy();
    }
  });
}

describe('server not reachable', () => {
  it('shows a plain empty state with Retry, exports nothing and turns the status dot red', async () => {
    await withPane(async (pane, inner) => {
      globalThis.fetch = (async () => {
        throw new TypeError('Failed to fetch');
      }) as typeof fetch;
      store.updateTelemetry({ connected: true });
      const bar = new StatusBar();
      const dot = bar.el.querySelector<HTMLElement>('[data-slot="engine-dot"]')!;
      assert.ok(dot.classList.contains('connected'));

      await pane.castRay();
      assert.deepEqual(inner.spectra, [], 'the last ray must not stand under the new one');
      assert.equal(inner.activeHosted, null);
      const retry = pane.el.querySelector<HTMLElement>('[data-spectra-retry-bar]')!;
      assert.equal(retry.hidden, false);
      assert.match(retry.textContent ?? '', /Server not reachable/);
      assert.equal(await pane.copyLatexTable(), '');
      assert.deepEqual(pane.getActiveSpectra(), []);
      assert.equal(store.get().telemetry.connected, false);
      assert.ok(dot.classList.contains('is-down') && !dot.classList.contains('connected'));
      assert.notEqual(inner.serverWatchTimer, null, 'keeps asking for the server');
      (bar as unknown as { destroy?: () => void }).destroy?.();
    });
  });

  it('a server that answers but has no spectrum leaves the dot alone', async () => {
    await withPane(async (pane, inner) => {
      globalThis.fetch = (async () => new Response('{}', { status: 502 })) as typeof fetch;
      store.updateTelemetry({ connected: true });
      await pane.castRay();
      assert.deepEqual(inner.spectra, []);
      assert.equal(store.get().telemetry.connected, true);
      assert.equal(inner.serverWatchTimer, null);
    });
  });
});

describe('a slow answer', () => {
  it("clears the last object's spectra before they stand under the new name", async () => {
    await withPane(async (pane, inner) => {
      const waiting: Array<(e: Error) => void> = [];
      globalThis.fetch = (() => new Promise((_ok, no) => waiting.push(no))) as typeof fetch;
      inner.lastCastParams = { object: CGM };
      const first = pane.castRay();
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(inner.spectra.length, 2, 'another ray of the same object keeps the picture');
      inner.lastCastParams = { object: { ...CGM, id: 'cgm-1' } };
      const cast = pane.castRay();
      assert.equal(inner.spectra.length, 2, 'no flash on a quick answer');
      await new Promise((r) => setTimeout(r, 300));
      assert.deepEqual(inner.spectra, []);
      pane.destroy();
      // Shared catalogue requests outlive this test unless they are answered.
      for (const no of waiting) no(new TypeError('stop'));
      await Promise.all([first, cast]);
    });
  });
});

describe('ray sliders on a stored ray', () => {
  const FRAME = [[0, 1, 0], [-1, 0, 0], [0, 0, 1]];
  const P0 = [30.4, 20.2, -200];
  const P1 = [-40.6, 60.8, 200];

  it('one step and back is the stored ray again; the step casts on the displaced end points', async () => {
    await withPane(async (pane, inner) => {
      const casts: any[] = [];
      globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
        const url = String(u);
        if (url.includes('manifest_v2.json')) {
          return Response.json({
            schema: 'tng50-viz/2', order: 'x-fastest', encoding: { type: 'log10-u8', empty: 0, q_min: 1, q_max: 255 },
            galaxy: { subhalo_id: 488530, redshift: 0, snapshot: 99 }, frame: { rows: FRAME },
            levels: { L0: { half_kpc: 300, n: 4, voxel_kpc: 150 } }, gas: { levels: ['L0'], fields: {} },
          });
        }
        if (url.endsWith('/api/hosted/raycast')) {
          casts.push(JSON.parse(String(init?.body)));
          return Response.json({
            source: 'hosted_option_b', synthetic: false, provenance: { snapshot_format: 'ArepoTng' },
            spectra: [{ name: 'HI', velocity_kms: [-100, 0, 100], flux_true: [1, 0.4, 1], flux_lsf: [1, 0.5, 1], flux_observed: [1, 0.5, 1], log10_n_cm2: 14 }],
          });
        }
        if (url.includes('catalog.json')) return Response.json({ galaxy: { subhalo_id: 488530 }, entries: [entry] });
        return new Response('', { status: 404 });
      }) as typeof fetch;
      const entry = { id: 'rand_b030_a084', b_kpc: 49.522, azimuth_deg: 84.069, inclination_deg: 32.8, p0: P0, p1: P1 };
      const p = pane as unknown as {
        activeHosted: unknown; viewMode: string;
        setRayBase(st: unknown, hosted: unknown, library: boolean): void;
        rayBase: { ray: { impactB: number; azimuthDeg: number; inclinationDeg: number } };
        syncControls(st: unknown): void;
      };
      const hosted = {
        sid: entry.id, bKpc: entry.b_kpc, azimuthDeg: entry.azimuth_deg, inclinationDeg: entry.inclination_deg, orientation: 'random',
        vSys: 0, totalComponents: 0, catalogSize: 1, sightlineIndex: 0, entryIds: [entry.id], entries: [entry],
        provenanceLabel: 'Library', cacheStatus: 'HIT', componentsByIonId: {}, ionModel: 'CLOUDY FG11',
      };
      p.activeHosted = hosted;
      p.setRayBase(store.get(), hosted, true);
      store.selectSightline(entry.id, p.rayBase.ray);
      p.syncControls(store.get());
      const az = pane.el.querySelector<HTMLInputElement>('[data-slider="azimuth"]')!;
      const slide = (v: string) => {
        az.value = v;
        az.dispatchEvent(new (az.ownerDocument.defaultView as any).Event('input'));
      };
      assert.equal(az.value, '84');

      slide('85');
      assert.equal(store.isCustomRayActive(), true);
      await new Promise((r) => setTimeout(r, 350));
      assert.equal(casts.length, 1);
      const disk = (q: number[]) => FRAME.map((r) => r[0] * q[0] + r[1] * q[1] + r[2] * q[2]);
      const off = (a: number[], b: number[]) => Math.hypot(...a.map((x, i) => x - b[i]));
      const moved = casts[0];
      assert.ok(off(moved.p0, disk(P1)) > 0.1 && off(moved.p0, disk(P1)) < 5, 'a one degree step stays beside the stored ray');
      assert.ok(off(moved.p1, disk(P0)) < 5, 'and keeps the library velocity sign');
      assert.match(pane.el.querySelector('[data-slot="sightline-b-solo"]')!.textContent!, /New ray/);
      assert.equal(inner.activeHosted, null);

      // Reload, link and session: a window that never drew the stored ray casts the same line.
      const address = store.getViewParams();
      assert.match(address, /from=rand_b030_a084/);
      store.setRayBaseId(null);
      (p as { rayBase: unknown }).rayBase = null;
      store.applyLinkedView(readViewParams(new URLSearchParams(address))!);
      await pane.castRay();
      const again = casts[casts.length - 1];
      assert.ok(casts.length > 1 && off(again.p0, moved.p0) < 0.01 && off(again.p1, moved.p1) < 0.01, 'the same line, not another with its angles');

      slide('84');
      assert.equal(store.getSelectedSightlineId(), entry.id, 'the stored ray itself, not a cast near it');
      assert.equal(store.isCustomRayActive(), false);
      assert.ok(Math.abs(store.get().ray.azimuthDeg - 84.069) < 1e-9);

      slide('90');
      pane.el.querySelector<HTMLButtonElement>('[data-action="snap-hosted"]')!.click();
      assert.equal(store.getSelectedSightlineId(), entry.id, 'Catalog returns to the ray you left');
    });
  });
});

describe('ray sliders on a survey ray of a local file', () => {
  it('a moved ray is cast on displaced end points and is not called one of the survey rays', async () => {
    await withPane(async (pane, inner) => {
      const local = { ...CGM, id: 'native-1', name: 'snapshot_600', suite: 'GIZMO', hdf5Path: '/data/s.hdf5', baseUrl: undefined };
      store.selectObject(local);
      const origins: number[][] = [];
      globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
        if (!String(u).endsWith('/api/ray/cast')) return new Response('', { status: 404 });
        origins.push(JSON.parse(String(init?.body)).ray.origin_kpc);
        return Response.json({
          source: 'rust-loaded', synthetic: false, provenance: { snapshot_format: 'Gizmo' },
          spectra: [{ name: 'HI', velocity_kms: [-100, 0, 100], flux_true: [1, 0.4, 1], flux_lsf: [1, 0.5, 1], flux_observed: [1, 0.5, 1], log10_n_cm2: 14 }],
        });
      }) as typeof fetch;
      const entries = [0, 1].map((k) => ({ id: `r${k}`, b_kpc: 30, azimuth_deg: 40, inclination_deg: 90, p0: [-100, 23 + k, 19], p1: [100, 23 + k, 19] }));
      const p = pane as unknown as { localSurveyObjectId: string; localSurveyEntries: unknown[]; activeHosted: { sid: string } | null };
      p.localSurveyObjectId = local.id;
      p.localSurveyEntries = entries;
      store.selectSightline('r1', { impactB: 0.1, azimuthDeg: 40, inclinationDeg: 90 });
      await pane.castRay();
      assert.equal(p.activeHosted?.sid, 'r1');
      const az = pane.el.querySelector<HTMLInputElement>('[data-slider="azimuth"]')!;
      const slide = async (v: string) => {
        az.value = v;
        az.dispatchEvent(new (az.ownerDocument.defaultView as any).Event('input'));
        await new Promise((r) => setTimeout(r, 300));
      };
      await slide('41');
      assert.equal(p.activeHosted, null);
      assert.match(pane.el.querySelector('[data-slot="sightline-b-solo"]')!.textContent!, /^New ray, b/);
      const at = origins.at(-1)!;
      const off = Math.hypot(at[0] + 100, at[1] - 24, at[2] - 19);
      assert.ok(off > 0.1 && off < 2, `moved ${off} kpc`);
      await slide('40');
      assert.equal(store.getSelectedSightlineId(), 'r1');
      assert.deepEqual(origins.at(-1), [-100, 24, 19]);
      assert.equal(inner.spectra.length, 1);
      store.selectObject(CGM);
    });
  });
});

describe('a two-point ray on a hosted galaxy', () => {
  it('is named with the COS table it was made with, in the page, the CSV and the figure caption', async () => {
    await withPane(async (pane, inner) => {
      const { presetId } = getObservatoryState();
      const row = (name: string) => ({
        name, velocity_kms: [-100, 0, 100], flux_true: [1, 0.4, 1], flux_lsf: [1, 0.5, 1], flux_observed: [1, 0.5, 1], log10_n_cm2: 14,
      });
      const sent: any[] = [];
      globalThis.fetch = (async (u: unknown, init?: RequestInit) => {
        if (!String(u).endsWith('/api/hosted/raycast')) return new Response('', { status: 404 });
        sent.push(JSON.parse(String(init?.body)).synthesis);
        return Response.json({
          source: 'hosted_option_b', synthetic: false, provenance: { snapshot_format: 'ArepoTng' }, spectra: [row('HI'), row('CIV')],
        });
      }) as typeof fetch;
      setObservatoryPreset('hst-cos');
      store.updateSpectraControls({ uvLsf: 'cos_g130m_lp4', rUV: 18000, bandFilter: 'ALL', selectedLineIds: undefined });
      const p = pane as unknown as { localSurveyObjectId: string; localSurveyEntries: unknown[]; exportSource(): never };
      p.localSurveyObjectId = CGM.id;
      p.localSurveyEntries = [{ id: 'custom-1', source: 'custom-two-point', b_kpc: 30, azimuth_deg: 40, inclination_deg: 90, p0: [-100, 23, 19], p1: [100, 23, 19] }];
      const caption = () =>
        instrumentText(buildExportContext({ spectra: pane, viewport: {}, split: {}, getActiveRightTab: () => 'spectra', readAnalysisSessionState: () => ({}) } as never));
      try {
        store.selectSightline('custom-1', { impactB: 0.1, azimuthDeg: 40, inclinationDeg: 90 });
        await pane.castRay();
        assert.equal(sent.at(-1).lsf, 'cos_g130m_lp4');
        assert.notEqual(inner.activeHosted, null, 'the ray sits in the sightline list');
        assert.equal(pane.getControlStatus()!.lsfLabel, 'COS G130M');
        const select = [...pane.el.querySelectorAll('select')].find((s) => s.querySelector('option[value="cos_g130m_lp4"]'))!;
        assert.equal(select.value, 'cos_g130m_lp4');
        assert.match(caption(), /COS LSF/);
        const head = () => spectraFileHeader(store.get(), p.exportSource(), pane.getActiveSpectra()).join('\n');
        // At z = 0 the G130M table holds H I 1216 but not C IV 1548.
        assert.match(head(), /R: UV HST\/COS G130M LP4 table \(HI 1216\), 18000 \(CIV 1548\)\. S\/N/);

        // Spectra on screen keep their own instrument when a control moves on.
        setObservatoryPreset('keck-hires');
        assert.equal(pane.getControlStatus()!.lsfLabel, 'COS G130M');
        assert.match(head(), /COS G130M/);
        await pane.castRay();
        assert.equal(pane.getControlStatus()!.lsfLabel.startsWith('R '), true);
        assert.doesNotMatch(head(), /COS/);
      } finally {
        store.updateSpectraControls({ uvLsf: undefined });
        setObservatoryPreset(presetId);
        store.selectObject(CGM);
      }
    });
  });
});

describe('a face-on ray below the slider floor', () => {
  it('starts from its true inclination, not from the 5 degrees the slider shows', async () => {
    await withPane(async (pane) => {
      const p = pane as unknown as {
        setRayBase(st: unknown, hosted: unknown, library: boolean): void;
        movedRayEnds(st: unknown, signal: AbortSignal): Promise<{ p0: number[]; p1: number[] }>;
        rayBase: { ray: { inclinationDeg: number } };
      };
      const st = store.get();
      const entry = { id: 'face', b_kpc: 30, p0: [30, 0, -200], p1: [30, 0, 200] };
      p.setRayBase(st, { sid: 'face', bKpc: 30, azimuthDeg: 0, inclinationDeg: 0, entries: [entry] }, false);
      assert.equal(p.rayBase.ray.inclinationDeg, 5);
      const at = async (ray: object) => p.movedRayEnds({ ...st, ray: { ...p.rayBase.ray, ...ray } }, new AbortController().signal);
      const tilt = (e: { p0: number[]; p1: number[] }) => (Math.acos(Math.abs(e.p1[2] - e.p0[2]) / 400) * 180) / Math.PI;
      assert.ok(tilt(await at({ azimuthDeg: 10 })) < 1e-3, 'azimuth alone leaves it face-on');
      assert.ok(Math.abs(tilt(await at({ inclinationDeg: 6 })) - 6) < 1e-6, 'the shown inclination is the cast one');
    });
  });
});

describe('one line for the cast, 3D and the 2D map', () => {
  it('a slider step names its line at once, before any cast, and the 3D page gets it in the frame of the cells', async () => {
    await withPane(async (pane) => {
      const local = { ...CGM, id: 'native-x', hdf5Path: '/x.hdf5', baseUrl: undefined } as typeof CGM;
      store.selectObject(local);
      globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
      const posted: Array<Record<string, any>> = [];
      const view = Object.assign(Object.create(Viewport3D.prototype), { pendingLocalSurvey: null, post: (m: any) => posted.push(m) });
      const onLine = () => view.postSyncRayPayload(store.get(), null);
      window.addEventListener(CAST_LINE_EVENT, onLine);
      try {
        // As the 3D page tells it: only the slider that moved counts, its other two values are rounded.
        const before = store.get().ray;
        (pane as any).isTrustedViewportMessage = () => true;
        (pane as any).handleWindowMessage({ data: { type: 'cgs-ray-selected', rayId: 'custom-ray', moved: 'azimuthDeg', impactB: 0.9, azimuthDeg: 77, inclinationDeg: 90 } });
        const ray = store.get().ray;
        assert.deepEqual(ray, { ...before, azimuthDeg: 77 });
        await new Promise((r) => setTimeout(r, 5));
        const want = rayFromStudioAngles(local, ray);
        const last = posted.at(-1)!;
        assert.deepEqual([last.p0, last.p1, last.frame], [want.p0, want.p1, 'cells']);
      } finally {
        window.removeEventListener(CAST_LINE_EVENT, onLine);
        store.selectObject(CGM);
      }
    });
  });
});

describe('a click on a line', () => {
  it('keeps that line when its ion becomes the field, and another field still picks its first line', async () => {
    await withPane(async (pane, inner) => {
      const p = pane as unknown as { selectedIonId: string | null };
      const lines = ['OVI_1032', 'CIV_1548', 'CIV_1550'];
      inner.spectra = lines.map((id) => ({ ...spectrum(id === 'CIV_1550' ? 'CIV_1548' : id), ionId: id }));
      store.patch({ activeField: 'OVI' });
      p.selectedIonId = 'CIV_1550';
      store.patch({ activeField: 'CIV' });
      assert.equal(p.selectedIonId, 'CIV_1550');
      store.patch({ activeField: 'OVI' });
      assert.equal(p.selectedIonId, 'OVI_1032');
    });
  });
});

describe('small Spectra rows', () => {
  it('an arrow key moves R to the next round value, also at the bounds (row 38)', () => {
    assert.deepEqual([stepR(18000, 1), stepR(18000, -1), stepR(10000, -1), stepR(9990, 1), stepR(1000, -1)], [19000, 17000, 9750, 10000, 950]);
    assert.deepEqual([stepR(300, -1), stepR(150000, 1)], [300, 150000]);
  });

  it('a column no line could show is a bound, and the gas column is named (rows 20, 106)', () => {
    const s = spectrum('HI_1216');
    assert.equal(columnLabels({ ...s, gasLogN: 14, logNTotal: 14 }, 1)[0], 'gas log₁₀ N 14.0');
    assert.equal(columnLabels({ ...s, logNTotal: 3.1 }, 1)[0], 'log₁₀ N < 10');
  });

  it('a flat panel over a strong column says the absorption is outside the window (row 34)', () => {
    const flat = new Float32Array([1, 1, 1]);
    const s = { ...spectrum('SiIII_1206'), intrinsic: flat, gasLogN: 15.7, logNTotal: 15.7 };
    assert.equal(absorbsOutsideWindow(s), true);
    assert.equal(absorbsOutsideWindow({ ...s, intrinsic: new Float32Array([0.94, 1, 1]) }), true, 'only the wing is in the window');
    assert.equal(absorbsOutsideWindow({ ...s, gasLogN: 11 }), false);
    assert.equal(absorbsOutsideWindow({ ...s, intrinsic: new Float32Array([1, 0.4, 1]) }), false);
  });

  it('ten quick clicks move ten sightlines (row 24)', async () => {
    await withPane(async (pane, inner) => {
      globalThis.fetch = (() => new Promise(() => {})) as unknown as typeof fetch;
      const entryIds = Array.from({ length: 20 }, (_, i) => `s${i}`);
      inner.activeHosted = {
        sid: 's3', bKpc: 1, azimuthDeg: 0, inclinationDeg: 20, orientation: 'random', vSys: 0, totalComponents: 0, catalogSize: 20,
        sightlineIndex: 3, entryIds, entries: [], provenanceLabel: '', cacheStatus: '', componentsByIonId: {},
      };
      for (let i = 0; i < 10; i++) pane.stepSightline(1);
      assert.equal(store.getSelectedSightlineId(), 's13');
    });
  });
});

describe('what a figure may say about the drawn spectra', () => {
  it('gives each band its own R, and none without an LSF', async () => {
    await withPane(async (pane, inner) => {
      const { rUV, rXray } = store.get().spectraControls;
      assert.notEqual(rUV, rXray);
      inner.lastCastParams = { object: CGM };
      assert.deepEqual(pane.getFigureFacts(), { cast: true, resolvingPower: `${rUV}`, shown: 'Voigt absorption spectra' });
      inner.spectra = [spectrum('OVII_21.6')];
      assert.equal(pane.getFigureFacts().resolvingPower, `${rXray}`);
      inner.spectra = [spectrum('OVI_1032'), spectrum('OVII_21.6')];
      assert.equal(pane.getFigureFacts().resolvingPower, `${rUV} (UV), ${rXray} (X-ray)`);
      (inner as unknown as { viewMode: string }).viewMode = 'detectability';
      assert.equal(pane.getFigureFacts().shown, 'the detectability plot');
      const lsf = settingsStore.get().lsfMode;
      settingsStore.update({ lsfMode: 'none' });
      try {
        assert.equal(pane.getFigureFacts().resolvingPower, '');
      } finally {
        settingsStore.update({ lsfMode: lsf });
      }
    });
  });

  it('leaves out the R of a band as soon as one of its lines has a tabulated LSF, in either order', async () => {
    await withPane(async (pane, inner) => {
      const { rXray } = store.get().spectraControls;
      inner.lastCastParams = { object: CGM };
      const own = pane as unknown as { fitInputFor(s: IonSpectrum, st: unknown): { lsf?: unknown } };
      const fitInputFor = own.fitInputFor.bind(pane);
      own.fitInputFor = (s, st) => ({ ...fitInputFor(s, st), lsf: s.ionId === 'SiII_1260' ? {} : undefined });
      const lines = [spectrum('SiII_1260'), spectrum('MgII_2796')];
      for (const spectra of [lines, [...lines].reverse()]) {
        inner.spectra = spectra;
        assert.equal(pane.getFigureFacts().resolvingPower, '');
        inner.spectra = [...spectra, spectrum('OVII_21.6')];
        assert.equal(pane.getFigureFacts().resolvingPower, `${rXray} (X-ray)`);
      }
    });
  });

  it('gives a loaded spectrum no b, R or S/N of the object, and calls the made-up one a demo', async () => {
    await withPane(async (pane, inner) => {
      inner.lastCastParams = { object: CGM };
      const load = (source_mode: string) =>
        pane.loadObservedArchiveSpectrum({
          target_id: 't', name: 'x', instrument: 'COS', resolution_r: 18000, z_abs: 0.1, source_mode,
          spectrum: { ion_id: 'obs_t', label: 'SDSS J0910+1014', band: 'UV', wavelength_a: 1031.9, velocity_kms: [-1, 0, 1], flux: [1, 0.5, 1], ew_milli_a: 5 },
        } as unknown as Parameters<SpectraPane['loadObservedArchiveSpectrum']>[0]);
      load('demo');
      assert.deepEqual(pane.getFigureFacts(), { cast: false, resolvingPower: '', shown: 'the loaded spectrum Demo: SDSS J0910+1014' });
      load('live_archive');
      assert.equal(pane.getFigureFacts().shown, 'the loaded spectrum SDSS J0910+1014');
    });
  });
});
