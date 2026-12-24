import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { CATALOG_OBJECTS, NATIVE_BENCHMARK_GALAXY, takeRetiredPresetNote } from '../../data/catalog';
import { createAskAgentHandlers } from '../../lib/askAgentDispatcher';
import { createProjectBundleHandlers } from '../../lib/sessionBundleDispatcher';
import { store } from '../../state/store';
import { workspaceRouter, type WorkspaceId } from '../../state/workspaceRouter';
import { withDom } from '../../test/domHarness';
import { sanitizeProjectBundle } from '../../lib/projectBundle';
import { AskChatDrawer } from '../AskChatDrawer';
import { ProjectBundleModal } from '../ProjectBundleModal';
import { RailSections } from '../RailSections';
import { ScaleRail } from '../ScaleRail';
import { SpectraPane } from '../SpectraPane';

const OTHER = CATALOG_OBJECTS.find((o) => o.scale === 'CGM' && o.id !== NATIVE_BENCHMARK_GALAXY.id && o.rawId)!;
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('controls open what they name', () => {
  it('Enter in the sidebar search opens the galaxy with that number', () =>
    withDom(async () => {
      store.selectObject(NATIVE_BENCHMARK_GALAXY);
      const rail = new ScaleRail({});
      document.body.appendChild(rail.el);
      try {
        const input = rail.el.querySelector<HTMLInputElement>('[data-slot="object-search"]')!;
        input.value = OTHER.rawId!;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        // The full catalogue is read first, so a number outside the starter list is found too.
        for (let i = 0; i < 200 && store.get().activeObject.id !== OTHER.id; i++) await tick(10);
        assert.equal(store.get().activeObject.id, OTHER.id);
      } finally {
        rail.destroy();
        store.patch({ searchQuery: '' });
        store.selectObject(NATIVE_BENCHMARK_GALAXY);
      }
    }));

  it('a local file in Recent that is no longer open says so', () =>
    withDom(async () => {
      localStorage.setItem(
        'cgs.rail.recent.v1',
        JSON.stringify([{ id: 'native-1', name: 'snapshot_150', suite: 'AREPO', scale: 'CGM' }]),
      );
      const host = document.createElement('div');
      document.body.appendChild(host);
      const rail = new RailSections(host);
      try {
        takeRetiredPresetNote();
        host.querySelector<HTMLElement>('[data-recent="native-1"]')!.click();
        await tick();
        assert.match(takeRetiredPresetNote() ?? '', /snapshot_150 is no longer open/);
        assert.equal(store.get().activeObject.id, NATIVE_BENCHMARK_GALAXY.id);
      } finally {
        rail.destroy();
      }
    }));

  it('"Open Analysis Tab" in the chat leaves 2D Maps for Spectra', () => {
    const opened: WorkspaceId[] = [];
    const tabs: string[] = [];
    const { handleAskNavigate } = createAskAgentHandlers({
      spectra: { el: {} },
      activateWorkspace: (ws: WorkspaceId) => opened.push(ws),
      setActiveRightTab: (_el: unknown, tab: string) => tabs.push(tab),
    } as never);
    const before = workspaceRouter.getActive();
    const layout = store.get().layoutMode;
    try {
      workspaceRouter.setActive('fits', { updateUrl: false });
      handleAskNavigate({ tab: 'analysis' });
      assert.deepEqual([opened, tabs], [['spectra'], ['analysis']]);
      assert.equal(store.get().layoutMode, layout, 'the layout of the 3D View is not touched');
    } finally {
      workspaceRouter.setActive(before, { updateUrl: false });
    }
  });

  it('the chat without a key says it cannot answer, and never calls that an AI draft', () =>
    withDom(async () => {
      const drawer = new AskChatDrawer({
        getContext: () => ({ scale: 'CGM', galaxyName: 'G', suite: 'S', redshift: 0, activeTab: 'spectra', topIons: [] }) as never,
        apiBase: 'http://x',
        fetchImpl: (async () => new Response('{"enabled":false}', { status: 200 })) as typeof fetch,
      });
      document.body.appendChild(drawer.el);
      try {
        drawer.open();
        const ask = async (q: string) => {
          drawer.el.querySelector<HTMLTextAreaElement>('[data-ask-input]')!.value = q;
          drawer.el.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          await tick(60);
          return drawer.el.textContent ?? '';
        };
        assert.match(await ask('how do I save this picture'), /No built-in answer to that/);
        const text = await ask('what is a dust lane');
        assert.match(text, /Dust Attenuation/);
        assert.doesNotMatch(text, /AI draft|ANTHROPIC_API_KEY/);
      } finally {
        drawer.destroy();
      }
    }));

  it('Save / Share names the Explorer layer on screen', () =>
    withDom(() => {
      const layerIn = (uiMode: 'explorer' | 'research') => {
        store.patch({ uiMode });
        return createProjectBundleHandlers({
          spectra: { getActiveSpectra: () => [] },
          isAdaptiveLodOpen: () => false,
          getExplorerLayer: () => 'starlight',
        } as never).captureCurrentBundle().viewport.layer;
      };
      assert.equal(layerIn('explorer'), 'starlight');
      assert.equal(layerIn('research'), store.get().activeField);
    }));

  it('Save / Share offers a picture in Explorer, and only there', () =>
    withDom(() => {
      let ui_mode = 'explorer';
      let saved = 0;
      const modal = new ProjectBundleModal({
        captureCurrentBundle: () => ({ ...sanitizeProjectBundle({}).bundle, ui_mode }) as never,
        applyProjectBundle: () => {},
        onCopyText: async () => true,
        onSavePicture: () => (saved += 1),
      });
      document.body.appendChild(modal.el);
      const btn = modal.el.querySelector<HTMLButtonElement>('[data-action="save-picture"]')!;
      modal.open();
      assert.equal(btn.style.display, '');
      btn.click();
      assert.equal(saved, 1);
      assert.equal(modal.isOpen(), false, 'the window must not be in the way');
      ui_mode = 'research';
      modal.open();
      assert.equal(btn.style.display, 'none');
      modal.close();
    }));

  it('a sightline that is not in the library is named as such; a newer pick is left alone', () => {
    const adopt = (hosted: { sid: string; entryIds: string[] }) =>
      (
        SpectraPane.prototype as unknown as { adoptHostedAsSelection: (h: unknown, id: string) => void }
      ).adoptHostedAsSelection.call({}, { bKpc: 50, azimuthDeg: 0, inclinationDeg: 90, ...hosted }, store.get().activeObject.id);
    try {
      store.selectObject(NATIVE_BENCHMARK_GALAXY);
      takeRetiredPresetNote();
      store.selectSightline('ray_2');
      adopt({ sid: 'ray_1', entryIds: ['ray_1', 'ray_2'] });
      assert.equal(store.getSelectedSightlineId(), 'ray_2', 'the cast of an earlier pick must not undo a newer one');
      assert.equal(takeRetiredPresetNote(), null);
      store.selectSightline('gone');
      adopt({ sid: 'ray_1', entryIds: ['ray_1', 'ray_2'] });
      assert.equal(store.getSelectedSightlineId(), 'ray_1');
      assert.match(takeRetiredPresetNote() ?? '', /not in this library/);
    } finally {
      store.selectSightline(null);
    }
  });

  it('main.ts wires the first card, the offline message, 2D Maps and the session window', () => {
    const main = readFileSync(resolve(process.cwd(), 'src/main.ts'), 'utf8');
    assert.match(main, /onLoadFile: \(\) => void hdf5Modal\.open\(\)/, 'Load a file opens Open Simulation');
    assert.match(main, /const toastCss = import\('\.\/styles\/cgs-toast\.css'\)/, 'message styles are read at start');
    assert.match(main, /showFitsLoadError\(\);\s+throw err;/, '2D Maps says in its place that it could not load');
    assert.match(main, /listenWindow\('online'[\s\S]{0,120}activateWorkspace\('fits'/, 'and loads when the network is back');
    assert.match(main, /setTimeout\(\(\) => \{\s+void Promise\.all\(\[import\('\.\/components\/ExportModal'\)/, 'Ctrl+S needs no server');
  });
});
