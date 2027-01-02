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

  /** An object whose cubes were built again: every ion names the new table, and H I still is the simulation's own. */
  const rebuiltOf = (dataset: string) => {
    const m = structuredClone(of(dataset));
    for (const [f, v] of Object.entries(m.gas.fields)) if (ION.test(f)) Object.assign(v, { ionization_model: 'c23-fg20', source: 'HaloSight v0.9.5 c23-fg20; H I source snapshot_x_HI; kernel width 3.85 cell radii' });
    return m;
  };
  const LINES = ['HI', 'MgII', 'OVI'];
  const OLD_RAY = 'Trident HM2012, H I from the simulation', NEW_RAY = 'CLOUDY c23.01 FG20, H I from the simulation';

  it('a ray cast through the cubes names the models they had', () => {
    const name = (m: unknown, ions = LINES) => portal.rayIonModel(m, ions);
    assert.equal(name(of('cgm-tng50-1')), OLD_RAY);
    assert.equal(name(of('cgm-fire-2')), OLD_RAY);
    assert.equal(name(of('cgm-dreams-cdm-sb5')), 'Trident HM2012', 'the H I of DREAMS cubes is from the table too');
    assert.equal(name(rebuiltOf('cgm-tng50-1')), NEW_RAY);
    const half = structuredClone(of('cgm-tng50-1'));
    half.gas.fields.OVI.ionization_model = 'c23-fg20';
    assert.equal(name(half), 'Trident HM2012, CLOUDY c23.01 FG20, H I from the simulation');
    assert.equal(name({ ...of('cgm-tng50-1'), generator: { gas: 'someone-else/1' } }, ['OVI']), 'ion model not recorded');
    assert.equal(name(of('ism-silcc')), 'no ion cubes');
    assert.equal(name(null), 'no ion cubes');
  });

  it('every portal shows that name for a new ray, and Trident for a ray saved before', async () => {
    await withDom(async ({ document }) => {
      for (const scale of ['cgm', 'icm', 'igm', 'ism']) {
        const src = readFileSync(resolve(process.cwd(), `../portals/${scale}/js/app.js`), 'utf8');
        const entry = src.match(/const entry = \{[^]*?\n {2}\};/)![0];
        assert.match(entry, /ion_model: ICM\.rayIonModel\(manifest, reg\.KEYS\)/, scale);
        assert.doesNotMatch(entry, /trident/i, scale);
        for (const wired of ['sightlineId: S.id, ionModel: e?.ion_model', 'if (e?.ion_model) { await clientFallback(', 'azimuth_deg ?? null, ...(e.ion_model && {ion_model: e.ion_model})}', 'delete e.ion_model; delete e.generated; delete e.cast_version; delete e._old;\n  IDB.put(']) {
          assert.ok(src.includes(wired), `${scale}: ${wired}`);
        }

        const { createGallery, kindOf, nShow } = await import(`../../../portals/${scale}/js/gallery.js`);
        const line = document.createElement('p'), body = src.match(/const rowSource = [^]*?\nfunction status\(\) \{[^]*?\n\}/)![0];
        const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
        const srcOf = (x: { src?: string; source?: string }) => x.src ?? x.source ?? '';
        const show = (ray: object, lib: string) => {
          const e = { id: 'face_b050_a000', orientation: 'face-on', b_kpc: 50, azimuth_deg: 0, generated: true, ...ray };
          new Function('CAT', 'S', '$', 'esc', 'nShow', 'kindOf', 'srcOf', 'SRC', 'barLabel', `${body}; status();`)(
            new Map([[e.id, e]]), { id: e.id }, () => line, esc, nShow, kindOf, srcOf, { source: lib }, () => {});
          const el = (tag: string) => document.createElement(tag);
          const els = { list: el('ul'), count: el('p'), search: el('input'), filter: Object.assign(el('input'), { value: 'all' }), showcase: el('input') };
          createGallery(els, { entries: () => [e], current: () => e.id, onPick: () => {}, libSource: () => lib }).render();
          return [line.textContent ?? '', els.list.querySelector<HTMLElement>('.tag')?.dataset.tip ?? ''];
        };
        for (const lib of ['sbi', 'trident']) {
          for (const model of [OLD_RAY, NEW_RAY]) {
            const [status, tip] = show({ ion_model: model }, lib);
            assert.ok(status.includes(`${model}, ±R200c`), `${scale} ${lib}: ${status}`);
            assert.ok(tip.startsWith(`A ray you cast with ${model}; `), `${scale} ${lib}: ${tip}`);
          }
        }
        const [status, tip] = show({ spectra: 'trident' }, 'sbi');
        assert.ok(status.includes('Trident HM2012, ±R200c'), `${scale}: ${status}`);
        assert.equal(tip, 'A ray you cast with Trident HM2012; library rays use THOR', scale);
        assert.doesNotMatch(show({ generated: undefined }, 'sbi').join(), /Trident|CLOUDY/, `${scale}: a library ray`);
      }
    });
  });

  it('the chat, the CSV and the saved figure name it as well', () => {
    for (const scale of ['cgm', 'icm', 'shared']) {
      const src = readFileSync(resolve(process.cwd(), `../portals/${scale}/js/chat.js`), 'utf8');
      const code = src.match(/const joinR = [^]*?\nexport function pageSnapshot[^]*?\n\}/)![0].replace(/^export /gm, '');
      const { pagePrefix, pageSnapshot } = new Function('PAGE_MAX', `${src.match(/^(?:const|function) (?:pick|isObj)\b.*$/gm)!.join('\n')}\n${code}\nreturn { pagePrefix, pageSnapshot };`)(600);
      assert.match(src, /async select_sightline[^]*?\.\.\.\(e\.ion_model && \{ion_model: e\.ion_model\}\)/, scale);
      const app = (e: object) => ({ getState: () => ({ id: 'x' }), entry: () => ({ id: 'x', ...e }) });
      assert.ok(pagePrefix(pageSnapshot(app({ ion_model: NEW_RAY }))).includes(`ion model=${NEW_RAY}`), scale);
      assert.ok(!pagePrefix(pageSnapshot(app({}))).includes('ion model'), scale);
    }
    for (const scale of ['cgm', 'shared']) assert.match(readFileSync(resolve(process.cwd(), `../portals/${scale}/js/features.js`), 'utf8'), /geometry: geo, ion_model: e\.ion_model/, scale);
    assert.match(readFileSync(resolve(process.cwd(), '../portals/shared/js/export3d.js'), 'utf8'), /Ion model: \$\{escLatex\(m\.ionModel\)\}/);
  });

  it('no page says that every hosted cube has one model', () => {
    for (const f of ['cgm/index.html', 'icm/index.html', 'igm/index.html', 'cgm/js/app.js', 'icm/js/app.js', 'igm/js/app.js', 'ism/js/app.js', 'icm/data/galaxy.json', 'learn/how-a-spectrum-is-made/js/ui/menu.js']) {
      const text = readFileSync(resolve(process.cwd(), '../portals', f), 'utf8');
      const all = text.match(/same ion model|3D ion cubes across all|the 3D ion cubes use|(?<!Older )3D ion cubes: Trident|"cubes":"Trident|with Trident HM2012 ion fractions|they use Trident|rays you cast: Trident/);
      assert.equal(all?.[0], undefined, f);
      if (f.endsWith('index.html')) assert.match(text, /id="methods-cubes">.*Some hosted 3D ion cubes use an older ion model/, f);
    }
  });
});
