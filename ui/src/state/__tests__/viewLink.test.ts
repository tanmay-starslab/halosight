import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS, NATIVE_BENCHMARK_GALAXY, takeRetiredPresetNote } from '../../data/catalog';
import { SCALE_PHYSICS } from '../../api/coreClient';
import { getObservatoryState, setObservatoryPreset, setObservedRedshift } from '../../lib/observatories';
import {
  buildExportContext,
  createProjectBundleHandlers,
  handleImportSessionAction,
} from '../../lib/sessionBundleDispatcher';
import { validateWorkspaceSessionObject } from '../../lib/workspaceSession';
import { withDom } from '../../test/domHarness';
import type { CosmicObject } from '../../types';
import { SettingsStore } from '../settingsStore';
import { parseWorkspaceHash, store, StudioStore, WORKSPACE_STORAGE_KEY } from '../store';

const GALAXY = NATIVE_BENCHMARK_GALAXY;
const OTHER = CATALOG_OBJECTS.find((o) => o.scale === GALAXY.scale && o.id !== GALAXY.id)!;
const RAY = { impactB: 0.306123, azimuthDeg: 84, inclinationDeg: 71.5 };
const at = (hash: string) => ({ url: `http://localhost:5173/${hash}` });
const resetObservatory = () => {
  setObservatoryPreset('hst-cos');
  setObservedRedshift(0);
};

const localFile = (id: string): CosmicObject => ({
  ...GALAXY,
  id: `native-${id}`,
  name: id,
  hdf5Path: `/data/${id}.hdf5`,
  openedWith: { max_cells: 1_000_000 },
});

describe('links, reloads and sessions keep the sightline and the instrument', () => {
  it('a copied link opens the same sightline, R, S/N and redshift in another browser', () => {
    let hash = '';
    withDom(() => {
      const s = new StudioStore();
      s.selectSightline('rand_b050_a084_s17452', RAY);
      s.updateSpectraControls({ rUV: 4750, snr: 66, rXray: 900, velWindow: 450, bTurbKms: 12 });
      setObservedRedshift(0.75);
      hash = s.getShareableHash();
      assert.match(new URL(s.getShareableUrl()).hash, /sl=rand_b050_a084_s17452/);
    }, at(''));
    resetObservatory();
    withDom(() => {
      const s = new StudioStore();
      const st = s.get();
      assert.equal(s.restoredInstrument, true);
      assert.equal(st.activeObject.id, GALAXY.id);
      assert.equal(s.getSelectedSightlineId(), 'rand_b050_a084_s17452');
      assert.equal(s.isCustomRayActive(), false);
      assert.deepEqual(st.ray, RAY);
      const { rUV, snr, rEUV, rXray, velWindow, bTurbKms } = st.spectraControls;
      assert.deepEqual([rUV, snr, rEUV, rXray, velWindow, bTurbKms], [4750, 66, 6000, 900, 450, 12]);
      assert.equal(getObservatoryState().zObs, 0.75);
    }, at(hash));
    resetObservatory();
  });

  it('a cast ray comes back as a cast ray, not as the nearest catalogue one', () => {
    let hash = '';
    withDom(() => {
      const s = new StudioStore();
      s.updateRay({ ...RAY, custom: true });
      hash = s.getShareableHash();
    }, at(''));
    withDom(() => {
      const s = new StudioStore();
      assert.equal(s.isCustomRayActive(), true);
      assert.equal(s.getSelectedSightlineId(), null);
      assert.deepEqual(s.get().ray, RAY);
    }, at(hash));
  });

  it('a link made before these fields still opens, with the default instrument', () => {
    const old = `#scale=${OTHER.scale}&obj=${OTHER.id}&layout=split&theme=light`;
    assert.equal(parseWorkspaceHash(old).view, undefined);
    withDom(() => {
      const s = new StudioStore();
      assert.equal(s.get().activeObject.id, OTHER.id);
      assert.equal(s.restoredInstrument, false);
      assert.equal(s.getSelectedSightlineId(), null);
      assert.equal(s.get().spectraControls.rUV, 18000);
    }, at(old));
  });

  it('coming back without a link restores the last view; a link never mixes with it', () =>
    withDom(() => {
      const view = 'sl=ray_7&ray=0.4,10,80&r=500&snr=9';
      localStorage.setItem(
        WORKSPACE_STORAGE_KEY,
        JSON.stringify({ scale: OTHER.scale, objectId: OTHER.id, theme: 'dark', layoutMode: '3d', view }),
      );
      const back = new StudioStore();
      assert.equal(back.getSelectedSightlineId(), 'ray_7');
      assert.equal(back.get().spectraControls.rUV, 500);
      const saved = JSON.parse(localStorage.getItem(WORKSPACE_STORAGE_KEY)!) as { view: string };
      assert.equal(saved.view, view);

      window.location.hash = `#scale=${GALAXY.scale}&obj=${GALAXY.id}`;
      const linked = new StudioStore();
      assert.equal(linked.getSelectedSightlineId(), null);
      assert.equal(linked.get().spectraControls.rUV, 18000);
    }, at('')));

  it('an address opened in a running tab sets the sightline and R of the object it names', () =>
    withDom(() => {
      const s = new StudioStore();
      s.applyHashNavigation(`#scale=${OTHER.scale}&obj=${OTHER.id}&sl=ray_3&ray=0.2,5,90&r=2000&snr=10`);
      assert.equal(s.get().activeObject.id, OTHER.id);
      assert.equal(s.getSelectedSightlineId(), 'ray_3');
      assert.equal(s.get().spectraControls.rUV, 2000);
      s.applyHashNavigation(`#scale=${OTHER.scale}&obj=${OTHER.id}&sl=ray_4&ray=0.3,5,90`);
      assert.equal(s.getSelectedSightlineId(), 'ray_4', 'the same object, another sightline');
      assert.equal(s.get().spectraControls.rUV, 2000, 'an address without R leaves R alone');
      s.updateSpectraControls({ velWindow: 900 });
      s.applyHashNavigation(`#scale=${OTHER.scale}&obj=${OTHER.id}&sl=ray_4&ray=0.3,5,90&r=2000&snr=10`);
      const own = SCALE_PHYSICS[OTHER.scale].defaultVelWindow;
      assert.equal(s.get().spectraControls.velWindow, own, 'a link without vw means the window of the scale');
    }, at('')));

  it('slider drags write the address once, after they stop', async () => {
    await withDom(async () => {
      await new Promise((r) => setTimeout(r, 350)); // stores of earlier tests write theirs first
      const s = new StudioStore();
      let writes = 0;
      const replace = window.history.replaceState.bind(window.history);
      window.history.replaceState = ((...a: Parameters<typeof replace>) => {
        writes += 1;
        replace(...a);
      }) as typeof replace;
      for (let i = 0; i < 40; i++) s.updateSpectraControls({ rUV: 1000 + 50 * i });
      assert.equal(writes, 0);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(writes, 1);
      assert.match(window.location.hash, /r=2950/);
    }, at(''));
  });

  it('says so when the object in a link does not exist', async () => {
    await withDom(async () => {
      takeRetiredPresetNote();
      const s = new StudioStore();
      s.applyHashNavigation('#scale=CGM&obj=cgm-999999999');
      assert.equal(s.isStandInShown(), true);
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(s.isStandInShown(), false);
      assert.match(takeRetiredPresetNote() ?? '', /cgm-999999999|catalogue could not be read/);
    }, at(''));
  });

  it('starts every object on its own default ray, whatever was open before', () =>
    withDom(() => {
      const s = new StudioStore();
      const first = { ...s.get().ray };
      s.selectSightline('ray_1', RAY);
      s.selectObject(OTHER);
      assert.deepEqual(s.get().ray, first);
      s.updateRay({ ...RAY, custom: true });
      s.selectObject({ ...OTHER });
      assert.deepEqual(s.get().ray, RAY, 'a re-framed object keeps its ray');
    }, at('')));
});

describe('the default instrument in Settings', () => {
  it('is applied at start, but not over the R and S/N a link or reload brought', () =>
    withDom(() => {
      const start = (restored: boolean) => {
        Object.assign(store, { restoredInstrument: restored });
        store.updateSpectraControls({ rUV: 4750, snr: 66 });
        new SettingsStore().dispose();
        const { rUV, snr } = store.get().spectraControls;
        return [rUV, snr];
      };
      assert.deepEqual(start(true), [4750, 66]);
      assert.notDeepEqual(start(false), [4750, 66]);
    }, at('')));
});

describe('a local file is loaded before its name is shown', () => {
  const setup = () => {
    const s = new StudioStore();
    const [a, b] = [localFile('arepo'), localFile('fire')];
    s.patch({ nativeSnapshots: [b, a] });
    s.selectObject(b);
    return { s, a, b };
  };

  it('opens the file again, keeps the old one until it has loaded, then shows the new one', () =>
    withDom(async () => {
      const { s, a, b } = setup();
      const opened: CosmicObject[] = [];
      let finish = () => {};
      s.setSnapshotOpener((obj) => {
        opened.push(obj);
        return new Promise((resolve) => {
          finish = () => resolve(obj);
        });
      });
      s.selectObject(b);
      assert.equal(opened.length, 0, 'the loaded file needs no reload');
      s.selectObject(a);
      await Promise.resolve();
      assert.equal(opened[0].id, a.id);
      assert.deepEqual(opened[0].openedWith, { max_cells: 1_000_000 });
      assert.equal(s.get().activeObject.id, b.id, 'the name must not run ahead of the data');
      finish();
      await s.objectReady();
      assert.equal(s.get().activeObject.id, a.id);
      assert.equal(s.get().nativeSnapshots[0].id, a.id);
    }, at('')));

  it('stays on the open file and says why when the other one cannot be opened', () =>
    withDom(async () => {
      const { s, a, b } = setup();
      takeRetiredPresetNote();
      s.setSnapshotOpener(() => Promise.reject(new Error('file moved')));
      s.selectObject(a);
      await s.objectReady();
      assert.equal(s.get().activeObject.id, b.id);
      assert.match(takeRetiredPresetNote() ?? '', /arepo.*file moved/);
    }, at('')));

  it('clicking back while the other file loads ends on the file clicked last, with its own data', () =>
    withDom(async () => {
      const { s, a, b } = setup();
      const opened: string[] = [];
      s.setSnapshotOpener(async (obj) => {
        opened.push(obj.id);
        await new Promise((r) => setTimeout(r, 5));
        return obj;
      });
      s.selectObject(a);
      await Promise.resolve();
      s.selectObject(b);
      await s.objectReady();
      assert.deepEqual(opened, [a.id, b.id]);
      assert.equal(s.get().activeObject.id, b.id);
      assert.equal(s.get().nativeSnapshots[0].id, b.id);
    }, at('')));

  it('loads the file again after the server restarted, also when it is picked later', () =>
    withDom(async () => {
      const { s, b } = setup();
      const opened: string[] = [];
      s.setSnapshotOpener(async (obj) => {
        opened.push(obj.id);
        return { ...obj };
      });
      s.localFileLost();
      assert.equal(s.heldFile(), null, 'other tabs must not be told that it is still there');
      await s.objectReady();
      assert.deepEqual(opened, [b.id]);
      assert.equal(s.heldFile()?.id, b.id);
      s.selectObject(OTHER);
      s.localFileLost();
      assert.equal(s.get().activeObject.id, OTHER.id, 'a hosted galaxy on screen stays');
      s.selectObject(b);
      await s.objectReady();
      assert.deepEqual(opened, [b.id, b.id]);
      assert.equal(s.get().activeObject.id, b.id);
    }, at('')));

  it('takes the name off the screen when the file is gone for good or replaced by another window', () =>
    withDom(async () => {
      const { s, b } = setup();
      takeRetiredPresetNote();
      s.setSnapshotOpener(() => Promise.reject(new Error('file moved')));
      s.localFileLost();
      await s.objectReady();
      assert.equal(s.get().activeObject.hdf5Path, undefined);
      assert.match(takeRetiredPresetNote() ?? '', /fire.*file moved.*Showing/);

      const t = setup().s;
      t.localFileLost(b.id);
      assert.equal(t.get().activeObject.id, b.id, 'the same file opened elsewhere changes nothing');
      t.localFileLost('native-other');
      assert.equal(t.get().activeObject.hdf5Path, undefined);
      assert.match(takeRetiredPresetNote() ?? '', /Another window.*fire was closed/);
    }, at('')));

  it('clicking twice while the file loads does not load it twice', () =>
    withDom(async () => {
      const { s, a } = setup();
      let loads = 0;
      s.setSnapshotOpener(async (obj) => {
        loads += 1;
        await new Promise((r) => setTimeout(r, 5));
        return obj;
      });
      s.selectObject(a);
      await Promise.resolve();
      s.selectObject(a);
      await s.objectReady();
      assert.equal(loads, 1);
      assert.equal(s.get().activeObject.id, a.id);
    }, at('')));

  it('a hosted galaxy picked while a file loads stays on screen', () =>
    withDom(async () => {
      const { s, a } = setup();
      s.setSnapshotOpener(async (obj) => {
        await new Promise((r) => setTimeout(r, 5));
        return obj;
      });
      s.selectObject(a);
      await Promise.resolve();
      s.selectObject(OTHER);
      await s.objectReady();
      assert.equal(s.get().activeObject.id, OTHER.id);
      assert.equal(s.get().nativeSnapshots[0].id, a.id, 'the server now holds the other file');
    }, at('')));
});

describe('saved sessions keep what is on screen', () => {
  const makeHost = () => {
    let view = 'grid';
    return {
      spectra: {
        el: {},
        getShownIonModel: () => 'c23',
        getSpectraViewMode: () => view,
        setSpectraViewMode: (next: string) => {
          view = next;
        },
        getActiveSpectra: () => [],
      },
      viewport: { getCameraPose: () => null, applyCameraPose: () => {} },
      split: { getRatio: () => 0.5, setRatio: () => {} },
      getActiveRightTab: () => 'spectra',
      setActiveRightTab: () => {},
      readAnalysisSessionState: () => ({}),
      applyAnalysisSessionState: () => {},
      showToast: () => {},
    };
  };

  it('the session file brings back the observed redshift, the Stack view, the sightline and R', () =>
    withDom(async () => {
      const host = makeHost();
      store.selectObject(GALAXY);
      store.selectSightline('ray_9', RAY);
      store.updateSpectraControls({ rUV: 4750, snr: 66 });
      setObservedRedshift(0.75);
      host.spectra.setSpectraViewMode('stack');
      const saved = JSON.parse(JSON.stringify(buildExportContext(host as never).serializeSession())) as Record<
        string,
        unknown
      >;

      resetObservatory();
      host.spectra.setSpectraViewMode('grid');
      store.selectObject(OTHER);
      store.updateSpectraControls({ rUV: 18000, snr: 25 });
      await handleImportSessionAction(host as never, saved);
      assert.equal(store.get().activeObject.id, GALAXY.id);
      assert.equal(getObservatoryState().zObs, 0.75);
      assert.equal(host.spectra.getSpectraViewMode(), 'stack');
      assert.equal(store.getSelectedSightlineId(), 'ray_9');
      assert.equal(store.get().spectraControls.rUV, 4750);
      resetObservatory();
    }, at('')));

  it('a session that names an ion model opens with it, another keeps the current one', () =>
    withDom(async () => {
      const host = makeHost();
      const calls: string[] = [];
      Object.assign(host.spectra, {
        setSelectedCloudyModel: (model: string) => calls.push(model) > 0,
        castRay: () => calls.push('cast'),
      });
      const session = { schema: 'cgs-session', schemaVersion: 1 };
      await handleImportSessionAction(host as never, { ...session, analysis: { cloudyModel: 'c17-fg11' } });
      assert.deepEqual(calls, ['c17-fg11', 'cast']);
      await handleImportSessionAction(host as never, { ...session, analysis: { cloudyModel: 'unknown' } });
      await handleImportSessionAction(host as never, session);
      assert.equal(calls.length, 2);
    }, at('')));

  it('the portable workspace file does too, and one without the field still opens', () =>
    withDom(async () => {
      const handlers = createProjectBundleHandlers({
        ...makeHost(),
        isAdaptiveLodOpen: () => false,
        setUiMode: () => {},
        applyLayerFromParam: () => {},
        applyPaletteFromParam: () => {},
        openLabByDeepLinkId: () => false,
        activateWorkspace: () => {},
      } as never);
      store.selectObject(GALAXY);
      store.selectSightline('ray_9', RAY);
      store.updateSpectraControls({ rUV: 4750, snr: 66 });
      const session = handlers.captureWorkspaceSession();
      store.selectObject(OTHER);
      store.updateSpectraControls({ rUV: 18000, snr: 25 });
      await handlers.applyWorkspaceSession(session);
      assert.equal(store.getSelectedSightlineId(), 'ray_9');
      assert.equal(store.get().spectraControls.rUV, 4750);

      const { view: _view, ...old } = session;
      assert.equal(validateWorkspaceSessionObject(old).ok, true);
      assert.equal(validateWorkspaceSessionObject({ ...old, view: 'nonsense' }).ok, false);
    }, at('')));
});
