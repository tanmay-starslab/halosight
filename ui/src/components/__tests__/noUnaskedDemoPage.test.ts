import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { setObservedRedshift } from '../../lib/observatories';
import { sanitizeProjectBundle } from '../../lib/projectBundle';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import { ArchiveCollectorModal } from '../ArchiveCollectorModal';
import { ChemEvoModal } from '../ChemEvoModal';
import { CosmicRaysModal } from '../CosmicRaysModal';
import { DiskIsmModal, buildDiskIsmCsvExports } from '../DiskIsmModal';
import { DmHaloLabModal } from '../DmHaloLabModal';
import { DustPolarizationModal } from '../DustPolarizationModal';
import { FitsWorkspace } from '../FitsWorkspace';
import { JwstAlmaModal } from '../JwstAlmaModal';
import { LyaMcrtModal } from '../LyaMcrtModal';
import { MhdTopologyModal } from '../MhdTopologyModal';
import { MlPhaseSpaceModal } from '../MlPhaseSpaceModal';
import { MockSpsModal } from '../MockSpsModal';
import { OutflowsLabModal } from '../OutflowsLabModal';
import { ProjectBundleModal } from '../ProjectBundleModal';
import { RadioObservatoryModal } from '../RadioObservatoryModal';
import { XrismSzModal } from '../XrismSzModal';
// @ts-expect-error portal JS has no types
import * as vizdata from '../../../../portals/cgm/js/vizdata.js';
// @ts-expect-error portal JS has no types
import { buildFilename, buildLatexCaption, getLegendInfo } from '../../../../portals/shared/js/export3d.js';

type Call = { url: string; body: Record<string, unknown> };

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const settle = () => new Promise((r) => setTimeout(r, 40));

const origFetch = globalThis.fetch;
const origObject = store.get().activeObject;

function serve(answer: (url: string) => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    calls.push({ url: String(input), body: typeof init?.body === 'string' ? JSON.parse(init.body) : {} });
    return answer(String(input));
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = origFetch;
  store.patch({ activeObject: origObject });
});

const NO_STARS = 'The open snapshot has too few star particles for this. Open a file with stars, or choose a demo by name.';

describe('the page asks for no demo the user did not choose', () => {
  it('Save / Share link carries sightline, R, S/N and redshift like File, Copy Link', async () => {
    await withDom(async ({ document }) => {
      serve(() => reply({ templates: [] }));
      store.updateSpectraControls({ rUV: 450, snr: 66 });
      setObservedRedshift(0.75);
      const capture = () => sanitizeProjectBundle({ title: 'Mine' }).bundle;
      const other = capture();
      other.dataset.halo_id = 'Another Halo';
      let copied = '';
      for (const [bundle, live] of [[capture(), true], [other, false]] as const) {
        const modal = new ProjectBundleModal({
          captureCurrentBundle: capture,
          applyProjectBundle: () => {},
          onCopyText: async (text: string) => {
            copied = text;
            return true;
          },
        });
        document.body.appendChild(modal.el);
        modal.open('save-restore');
        (modal as unknown as { draftBundle: typeof bundle }).draftBundle = bundle;
        modal.el.querySelector<HTMLButtonElement>('[data-action="copy-deeplink"]')?.click();
        await settle();
        const fields = new URLSearchParams(copied.split('#')[1] ?? '');
        if (live) {
          assert.equal(`#${copied.split('#')[1]}`, store.getShareableHash());
          assert.deepEqual([fields.get('r'), fields.get('snr'), fields.get('z')], ['450', '66', '0.75']);
        } else {
          assert.ok(!copied.includes('#'), 'a project from the library does not get the view on screen');
        }
        modal.dispose();
      }
    });
  });

  it('opening the archive window sends no search, and no demo search', async () => {
    await withDom(async ({ document }) => {
      const calls = serve((url) => reply(url.includes('providers') ? { providers: [], presets: [], cached: [] } : {}));
      const modal = new ArchiveCollectorModal();
      document.body.appendChild(modal.el);
      modal.open();
      await settle();
      assert.deepEqual(calls.filter((c) => c.url.includes('cone-search')), []);
      assert.match(modal.el.textContent ?? '', /Demo rows/);
      modal.close();
    });
  });

  it('Disk ISM asks for the open file only, and shows its gas when it has no stars', async () => {
    await withDom(async ({ document }) => {
      const calls = serve((url) =>
        url.includes('galaxy-kinematics')
          ? reply({ error: NO_STARS, code: 'no_stars' }, 422)
          : reply({ snapshot_name: 'gas_only', redshift: 0.1, model: 'br06', model_name: 'BR06', m_hi_msun: 1e9, m_h2_msun: 1e8, f_h2: 0.1, radial_profile: [], ks_pixels: [], ks_reference_lines: [], is_demo_fallback: false }),
      );
      const modal = new DiskIsmModal();
      document.body.appendChild(modal.el);
      modal.open();
      await settle();
      assert.equal(calls.length, 2);
      for (const c of calls) assert.ok(!('fallback_preset' in c.body), c.url);
      const text = modal.el.textContent ?? '';
      assert.ok(text.includes(NO_STARS), 'the reason is shown');
      assert.ok(text.includes('gas_only') && text.includes('Pixels'), 'the gas half is shown');
      modal.destroy();
    });
  });

  it('2D Maps asks for no demo map of an object the server has no gas for', async () => {
    await withDom(async ({ document }) => {
      localStorage.clear();
      const calls = serve(() => reply({ error: 'x' }, 404));
      store.patch({ activeObject: { ...origObject, id: 'no-gas-here', name: 'No Gas Here', hdf5Path: undefined } });
      const maps = new FitsWorkspace();
      document.body.appendChild(maps.el);
      maps.setActive(true);
      await new Promise((r) => setTimeout(r, 600));
      assert.deepEqual(calls.filter((c) => /maps\/(render|jobs)/.test(c.url)), []);
      assert.match(maps.el.textContent ?? '', /No .* map for No Gas Here/);
      maps.destroy();
    });
  });

  it('an opened file is not sent as an object id', async () => {
    await withDom(async ({ document }) => {
      const calls = serve(() => reply({ error: 'x' }, 409));
      for (const [obj, id] of [
        [{ ...origObject, id: 'native-7', hdf5Path: '/data/cutout_7.hdf5' }, undefined],
        [{ ...origObject, id: 'cgm-488530', hdf5Path: undefined }, 'cgm-488530'],
      ] as const) {
        store.patch({ activeObject: obj as typeof origObject });
        const modal = new LyaMcrtModal();
        document.body.appendChild(modal.el);
        modal.open();
        await settle();
        calls.length = 0;
        const select = [...modal.el.querySelectorAll('select')].find((s) => s.querySelector('[value="active_snapshot"]'))!;
        select.value = 'active_snapshot';
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        const sent = calls.find((c) => c.url.includes('run-snapshot'));
        assert.ok(sent, 'the snapshot run was asked for');
        assert.equal(sent.body.object_id, id);
        modal.close();
      }
    });
  });

  it('the cosmic ray lab sends no rate of a model for the opened file, only the one the user sets', async () => {
    await withDom(async ({ document }) => {
      const calls = serve(() => reply({ error: 'no', code: 'no_sfr' }, 422));
      const modal = new CosmicRaysModal();
      document.body.appendChild(modal.el);
      modal.open();
      await settle();
      const rates = () => calls.filter((c) => c.url.includes('/api/cr/transport') && c.body.preset === 'active').map((c) => c.body.sfr_msun_yr);
      const select = [...modal.el.querySelectorAll('select')].find((s) => s.querySelector('[value="active"]'))!;
      select.value = 'active';
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      assert.deepEqual(rates(), [undefined]);
      const slider = modal.el.querySelector<HTMLInputElement>('[data-slot="sfr"]')!;
      slider.value = '1';
      slider.dispatchEvent(new Event('input', { bubbles: true }));
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(rates().at(-1), 10);
      modal.close();
    });
  });

  it('a refused source takes the figures of the source before it off the screen', async () => {
    const labs = {
      ChemEvoModal, CosmicRaysModal, DmHaloLabModal, DustPolarizationModal, JwstAlmaModal, LyaMcrtModal,
      MhdTopologyModal, MlPhaseSpaceModal, MockSpsModal, OutflowsLabModal, RadioObservatoryModal, XrismSzModal,
    };
    for (const [name, Lab] of Object.entries(labs)) {
      await withDom(async ({ document }) => {
        serve(() => reply({ error: NO_STARS, code: 'no_stars' }, 422));
        const modal = new (Lab as new () => { el: HTMLElement; open: () => void; close: () => void })();
        document.body.appendChild(modal.el);
        modal.open();
        await settle();
        const select = [...modal.el.querySelectorAll('select')].find((s) => s.querySelector('[value^="active"]'))!;
        select.value = select.querySelector<HTMLOptionElement>('[value^="active"]')!.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((r) => setTimeout(r, 400));
        const pane = modal.el.querySelector<HTMLElement>('.lab-refused[data-refused]');
        assert.ok(pane?.dataset.refused?.includes('too few star particles'), `${name}: ${pane?.dataset.refused}`);
        modal.close();
      });
    }
  });

  it('rates estimated from gas density are called that in the 3D view, its files and the disk lab', async () => {
    const SENTENCE = 'Star formation rate estimated from gas density';
    for (const note of [undefined, SENTENCE]) {
      const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'src/__tests__/fixtures/hosted_manifest_v2_1496.json'), 'utf8'));
      const cubes = JSON.parse(JSON.stringify(raw.gas.fields.nH.cubes).replaceAll('/nH.', '/SFR.'));
      raw.gas.fields.SFR = { ...raw.gas.fields.nH, cubes, label: note ?? 'SFR', ...(note ? { sfr_estimate: note } : {}) };
      const manifest = await vizdata.loadManifestV2('http://offline.local/manifest_v2.json', { fetchText: async () => JSON.stringify(raw) });
      const [sfr] = vizdata.ismFieldList(manifest);
      assert.equal(sfr.spoken, note ?? 'star formation rate density');
      const viewer = { manifest, species: 'SFR', mode: 'integral' };
      const said = (text: string) => assert.equal(text.includes(SENTENCE), Boolean(note), text);
      said(sfr.label);
      said(getLegendInfo(viewer).titleMath);
      said(buildLatexCaption(viewer));
      assert.equal(buildFilename(viewer, 0, 0, 'png').includes('SFR_estimated_from_gas_density'), Boolean(note));
      assert.ok(!buildFilename({ ...viewer, species: 'nH' }, 0, 0, 'png').includes('estimated'));

      const [csv] = buildDiskIsmCsvExports(null, { csv: 'a\n1', sfr_estimate: note }, 'k13');
      assert.equal(csv.filename, `galaxy_disk_hih2_k13${note ? '_SFR_estimated_from_gas_density' : ''}.csv`);
      await withDom(async ({ document }) => {
        const h2 = { snapshot_name: 'cutout_7', csv: 'a\n1', total_sfr_msun_yr: 1.5, m_hi_msun: 1e9, m_h2_msun: 1e9, f_h2: 0.5, radial_profile: [], ks_pixels: [], ks_reference_lines: [], sfr_estimate: note };
        serve((url) => (url.includes('hih2') ? reply(h2) : reply({ error: NO_STARS, code: 'no_stars' }, 422)));
        const modal = new DiskIsmModal();
        document.body.appendChild(modal.el);
        modal.open();
        await settle();
        const pills = modal.el.querySelector('[data-slot="ks-pills"]')!.textContent!;
        assert.ok(pills.includes('1.50'), pills);
        said(pills);
        modal.close();
      });
    }
  });
});
