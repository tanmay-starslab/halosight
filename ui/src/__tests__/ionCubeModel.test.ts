import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { ION_CUBE_NOTE, ionCubeModel, ionModelNote } from '../lib/ionCubeModel';
// @ts-expect-error -- plain JS shared portal module
import * as portal from '../../../portals/shared/js/ion_cube_model.js';
// @ts-expect-error -- plain JS shared portal module
import { buildFigureVisualCaption, buildLatexCaption, getPubLayout } from '../../../portals/shared/js/export3d.js';
import { Viewport3D } from '../components/Viewport3D';
import { store } from '../state/store';
import { withDom } from '../test/domHarness';
import { buildOfflineVolumeHtml, type ExportCube } from '../lib/offlineVolumeHtml';

interface Rec {
  dataset: string;
  ionization_model?: string;
  galaxy: { sim: string };
  generator: { gas: string };
  gas: { fields: Record<string, { source: string; ionization_model?: string }> };
}
const read = (p: string) => JSON.parse(readFileSync(resolve(process.cwd(), p), 'utf8'));
/** What the hosted manifests of 25 December 2026 record, one entry per dataset and field list. */
const records = read('src/__tests__/fixtures/ion_cube_records.json') as Rec[];
const registry = read('../data/dataset_registry.json').datasets as Array<{ id: string; scale: string; sf_gas?: { model: string }; ion_cubes?: { metals: string; h_i: string } }>;
const of = (dataset: string) => records.find((r) => r.dataset === dataset)!;
const ION = /^[A-Z][a-z]?[IVX]+$/;

describe('ion model of the hosted cubes, from their own records', () => {
  it('covers every dataset, names what the registry names, and leaves every gas field alone', () => {
    assert.deepEqual([...new Set(records.map((r) => r.dataset))].sort(), registry.map((d) => d.id).sort());
    for (const r of records) {
      const reg = registry.find((d) => d.id === r.dataset)!;
      const fields = Object.keys(r.gas.fields);
      const ions = fields.filter((f) => ION.test(f));
      assert.equal(ions.length > 0, reg.scale !== 'ISM', r.dataset);
      assert.equal(Boolean(reg.ion_cubes), ions.length > 0, `${r.dataset}: ion_cubes in the registry`);
      for (const f of fields) {
        const model = ionCubeModel(r, f);
        assert.equal(portal.ionCubeModel(r, f), model, `${r.dataset} ${f}: both copies of the rule`);
        assert.equal(portal.ionModelNote(model), ionModelNote(model));
        if (!ions.includes(f)) assert.equal(model, '', `${r.dataset} ${f}`);
        else assert.equal(model, f === 'HI' ? reg.ion_cubes!.h_i : reg.ion_cubes!.metals, `${r.dataset} ${f}`);
        assert.equal(ionModelNote(model), model && model !== 'snapshot_x_HI' ? ION_CUBE_NOTE : '');
      }
    }
  });

  it('H I needs no note only where the simulation gives it and no star-forming gas rule applies', () => {
    const right = records.filter((r) => ionCubeModel(r, 'HI') === 'snapshot_x_HI').map((r) => r.dataset);
    const noRule = registry.filter((d) => d.scale !== 'ISM' && d.sf_gas?.model === 'None').map((d) => d.id);
    assert.deepEqual(right.sort(), noRule.sort());
    assert.equal(ionCubeModel(of('cgm-dreams-cdm-sb5'), 'HI'), 'trident-hm2012', 'DREAMS cubes say so themselves');
  });

  it('a rebuilt or local cube that names its model gets no note; an unknown builder does', () => {
    const tng = of('cgm-tng50-1');
    assert.equal(ionModelNote(ionCubeModel({ ...tng, ionization_model: 'c23-fg20' }, 'MgII')), '');
    const one = structuredClone(tng);
    one.gas.fields.MgII.ionization_model = 'c23-fg20';
    assert.equal(ionModelNote(ionCubeModel(one, 'MgII')), '');
    assert.equal(ionModelNote(ionCubeModel(one, 'OVI')), ION_CUBE_NOTE);
    const unknown = { ...tng, generator: { gas: 'someone-else/1' } };
    assert.equal(ionCubeModel(unknown, 'OVI'), 'not recorded');
    assert.equal(ionModelNote('not recorded'), ION_CUBE_NOTE);
    assert.equal(ionCubeModel(tng, 'toString'), '');
    assert.equal(ionCubeModel(null, 'OVI'), '');
  });

  it('the colour bar legend of every 3D viewer says it per object and per ion, outside the field name that figures read', async () => {
    const old = of('cgm-tng50-1'), rebuilt = structuredClone(old), fire = of('cgm-fire-2');
    for (const f of Object.keys(rebuilt.gas.fields)) if (ION.test(f)) rebuilt.gas.fields[f].ionization_model = 'c23-fg20';
    await withDom(async ({ document }) => {
      for (const scale of ['cgm', 'icm', 'igm']) {
        const src = readFileSync(resolve(process.cwd(), `../portals/${scale}/js/viewer3d.js`), 'utf8');
        const host = document.createElement('div') as unknown as HTMLElement;
        host.innerHTML = src.match(/<div class="v3d-ov v3d-leg"[^\n]*/)![0].replaceAll('${ION_CUBE_NOTE}', portal.ION_CUBE_NOTE);
        const legend = host.querySelector<HTMLElement>('.v3d-leg')!, words = legend.querySelector<HTMLElement>('.mdl')!;
        assert.equal(words.textContent, 'Older ion model');
        assert.equal(words.dataset.tooltip, ION_CUBE_NOTE);
        assert.equal(words.closest('.ttl'), null);
        // One page, one legend: objects and ions change without a reload.
        for (const [manifest, field, shown] of [
          [old, 'OVI', true], [rebuilt, 'OVI', false], [old, 'OVI', true], [old, 'nH', false], [old, 'HI', true],
          [fire, 'HI', false], [fire, 'MgII', true], [null, 'OVI', false],
        ] as const) {
          portal.showIonTag(legend, manifest, field);
          assert.equal(!words.hidden, shown, `${scale} ${manifest?.dataset} ${field}`);
        }
      }
    });
  });

  it('3D figure captions carry the note for the ion drawn or weighting the velocity, and only then', () => {
    const viewer = (species: string, extra: object = {}) => ({
      manifest: of('cgm-tng50-1'), species, mode: 'integral', frame: { R200c: 200 }, getSceneSnapshot: () => ({ species, mode: 'integral' }), ...extra,
    });
    for (const [field, want] of [['MgII', ION_CUBE_NOTE], ['nH', '']]) {
      assert.equal(getPubLayout(viewer(field), { caption: false }).capLines.join(' '), want, `${field} figure saved without its caption`);
    }
    for (const caption of [buildLatexCaption, buildFigureVisualCaption]) {
      const count = (v: object) => (caption(v) as string).split(ION_CUBE_NOTE).length - 1;
      assert.equal(count(viewer('MgII')), 1);
      assert.equal(count(viewer('nH')), 0);
      assert.equal(count(viewer('vlos', { weightBound: 'OVI' })), 1);
      assert.equal(count(viewer('vlos', { weightBound: 'nH' })), 0);
      assert.equal(count(viewer('MgII', { mode: 'emission' })), 0);
      assert.equal(count(viewer('MgII', { manifest: { ...of('cgm-tng50-1'), ionization_model: 'c23-fg20' } })), 0);
    }
  });

  it('the offline 3D page says it under the picture', () => {
    const n = 8;
    const cube = {
      n, half: 10, level: 'L0', data: new Uint8Array(n ** 3).fill(9), stride: 1, mask: 0, field: 'MgII', label: 'Mg II', units: 'cm^-3',
      vmin: -9, vmax: -3, lo: -8, hi: -4, opacity: 1, volK: 1, volGain: 1, cmap: 'viridis', lut: new Uint8Array(1024),
      camera: { pos: [0, 0, 50], target: [0, 0, 0], up: [0, 1, 0], fov: 30 }, galaxy: { sim: 'TNG50-1', id: 1, z: 0 },
    } as ExportCube;
    assert.ok(buildOfflineVolumeHtml({ ...cube, note: ION_CUBE_NOTE }).includes(`zoom. ${ION_CUBE_NOTE}</div>`));
    assert.ok(!buildOfflineVolumeHtml(cube).includes('older ionization model'));
  });

  it('the 3D badge names the model of the manifest, and exported figures get the line of the field the 3D page draws', async () => {
    await withDom(async ({ window, document }) => {
      const prevFetch = globalThis.fetch, prev = store.get();
      const manifest = { schema: 'tng50-viz/2', levels: {}, ...of('cgm-tng50-1') };
      const served = { ...manifest, gas: { levels: [], ...manifest.gas } };
      globalThis.fetch = (async (u: RequestInfo | URL) =>
        String(u).includes('manifest_v2') ? new Response(JSON.stringify(served)) : new Response('{}', { status: 404 })) as typeof fetch;
      const at = (n: string) => ({ ...prev.activeObject, id: n, vizBaseUrl: `https://example.test/${n}/`, vizManifestUrl: `https://example.test/${n}/manifest_v2.json` });
      store.patch({ activeObject: at('badge-a'), activeField: 'OVI', renderMode: 'volume' });
      const vp = new Viewport3D({});
      document.body.appendChild(vp.el);
      const badge = () => vp.el.querySelector<HTMLElement>('[data-slot="cloudy-grid-badge"]');
      try {
        for (let k = 0; k < 100 && !/HM2012/.test(badge()?.textContent ?? ''); k++) await new Promise((r) => setTimeout(r, 10));
        assert.match(badge()?.textContent ?? '', /Trident HM2012/);
        assert.equal(badge()?.getAttribute('data-tooltip'), ION_CUBE_NOTE);
        // The figure dialogs take the line from the captured frame: here an ion picked inside the 3D page, another origin.
        store.patch({ activeField: 'nH' });
        const line = document.createElement('p') as unknown as HTMLElement;
        const frame = vp.el.querySelector<HTMLIFrameElement>('iframe')!;
        const source = frame.contentWindow ?? { postMessage() {} };
        Object.defineProperty(frame, 'contentWindow', { value: source, configurable: true });
        const loadId = Number(new URL(frame.src, window.location.href).searchParams.get('load_id') ?? 1);
        for (const [field, want] of [['OVI', ION_CUBE_NOTE], ['nH', '']] as const) {
          portal.showIonNote(line, served, field);
          const data = { type: 'cgs:capture-frame-result', loadId, dataUrl: 'data:image/png;base64,AA==', ionNote: portal.shownIonNote(line), view: { heightKpc: 300, field } };
          window.dispatchEvent(new window.MessageEvent('message', { data, origin: window.location.origin, source: source as never }) as never);
          assert.equal(vp.capturedIonNote(), want, field);
          assert.deepEqual(vp.capturedView(), { heightKpc: 300, flat: false, field, bar: null });
        }
        const failed = { type: 'cgs:capture-frame-result', loadId, dataUrl: null };
        window.dispatchEvent(new window.MessageEvent('message', { data: failed, origin: window.location.origin, source: source as never }) as never);
        assert.equal(vp.capturedView()?.field, 'nH', 'a failed capture says nothing about the picture before it');
      } finally {
        vp.dispose();
        globalThis.fetch = prevFetch;
        store.patch({ activeObject: prev.activeObject, activeField: prev.activeField, renderMode: prev.renderMode });
      }
    });
  });
});
