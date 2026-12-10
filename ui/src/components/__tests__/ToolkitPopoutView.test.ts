import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  resetBackendsStatusCacheForTests,
  setCachedBackendsStatus,
} from '../../lib/backendProvenance';
import { createToolkitPopoutActivator } from '../../lib/toolkitPopoutActivator';
import { getToolkitById, sanitizeDownloadBasename } from '../../lib/toolkitRegistry';
import { settingsStore } from '../../state/settings';
import { store } from '../../state/store';
import { workspaceRouter, type BroadcastChannelLike } from '../../state/workspaceRouter';
import { withDom } from '../../test/domHarness';
import { FloatingWindowManager } from '../FloatingWindowManager';
import { ToolkitPopoutView } from '../ToolkitPopoutView';

describe('ToolkitPopoutView DOM lifecycle and createToolkitPopoutActivator concurrency', () => {
  it('mounts toolkit companion, updates dynamic slots in-place, routes actions, and cleans up on destroy', async () => {
    const prevState = store.get();
    await withDom(async ({ document }) => {
      const launchedLabs: string[] = [];
      const selectedToolkits: string[] = [];
      const copied: Array<{ text: string; label: string }> = [];
      let exitCalls = 0;
      let themeToggles = 0;

      const view = new ToolkitPopoutView({
        onLaunchNativeLab: (id) => launchedLabs.push(id),
        onSelectToolkit: (id) => selectedToolkits.push(id),
        onExitPopout: () => {
          exitCalls += 1;
        },
        onToggleTheme: () => {
          themeToggles += 1;
        },
        onCopyText: (text, label) => copied.push({ text, label }),
      });
      document.body.appendChild(view.el);

      assert.equal(view.setToolkit('cloudy'), true);
      assert.equal(view.el.classList.contains('active'), true);
      assert.equal(view.el.dataset.toolkitId, 'cloudy');
      assert.equal(view.getActiveToolkit()?.id, 'cloudy');

      const targetSlot = view.el.querySelector('[data-slot="kv-target"]')!;
      const scaleSlot = view.el.querySelector('[data-slot="kv-scale"]')!;
      const impactSlot = view.el.querySelector('[data-slot="kv-impact"]')!;
      const deckPre = view.el.querySelector('[data-slot="deck-preview"]')!;
      const selectEl = view.el.querySelector<HTMLSelectElement>('[data-action="switch-toolkit"]')!;

      assert.equal(targetSlot.textContent, prevState.activeObject.name);
      assert.equal(scaleSlot.textContent, prevState.activeScale);

      // setFitsPath updates deck preview in-place without rebuilding selectEl
      view.setFitsPath('/tmp/data/obs_cube.fits');
      assert.equal(view.el.querySelector('[data-action="switch-toolkit"]'), selectEl);
      assert.ok(deckPre.textContent!.length > 0);

      // Store updates reflect in dynamic slots in-place
      store.patch({ activeScale: 'ICM', theme: 'light' });
      store.updateRay({ impactB: 0.65 });
      assert.equal(scaleSlot.textContent, 'ICM');
      assert.equal(impactSlot.textContent, '0.65');
      assert.equal(view.el.querySelector('[data-slot="theme-label"]')?.textContent, 'Dark');
      assert.equal(view.el.querySelector('[data-action="switch-toolkit"]'), selectEl);

      // Control buttons and switcher dispatch callbacks
      selectEl.value = 'pyneb';
      selectEl.dispatchEvent(new Event('change'));
      assert.deepEqual(selectedToolkits, ['pyneb']);

      view.el.querySelector<HTMLButtonElement>('[data-action="launch-native"]')?.click();
      assert.equal(launchedLabs.length, 1);

      view.el.querySelector<HTMLButtonElement>('[data-action="toggle-theme"]')?.click();
      assert.equal(themeToggles, 1);

      view.el.querySelector<HTMLButtonElement>('[data-action="copy-install"]')?.click();
      view.el.querySelector<HTMLButtonElement>('[data-action="copy-deck"]')?.click();
      view.el.querySelector<HTMLButtonElement>('[data-action="copy-bibtex"]')?.click();
      assert.equal(copied.length, 3);

      view.el.querySelector<HTMLButtonElement>('[data-action="exit-popout"]')?.click();
      assert.equal(exitCalls, 1);

      // setToolkit(null) resets active state cleanly
      assert.equal(view.setToolkit(null), false);
      assert.equal(view.el.classList.contains('active'), false);
      assert.equal(view.getActiveToolkit(), null);

      view.destroy();
      assert.equal(view.el.isConnected, false);

      // Store update after destroy must not throw
      store.patch({ activeScale: prevState.activeScale, theme: prevState.theme, ray: prevState.ray });
    });
    workspaceRouter.setActiveToolkit(null, { updateUrl: false });
  });

  it('guards createToolkitPopoutActivator against stale async races and chunk load failures', async () => {
    let resolveFirst!: (val: { setFitsPath: (p: string | null) => void; setToolkit: (id: string | null) => boolean }) => void;
    let resolveSecond!: (val: { setFitsPath: (p: string | null) => void; setToolkit: (id: string | null) => boolean }) => void;
    let callCount = 0;

    let datasetToolkit: string | null = null;
    let shellVisible = true;
    const setToolkitCalls: Array<string | null> = [];
    const errors: unknown[] = [];

    const mockView = {
      setFitsPath: () => {},
      setToolkit: (id: string | null) => {
        setToolkitCalls.push(id);
        return Boolean(id);
      },
    };

    const activate = createToolkitPopoutActivator({
      loadRegistry: () => Promise.resolve({ getToolkitById }),
      ensurePopoutView: () => {
        callCount += 1;
        if (callCount === 1) {
          return new Promise((r) => {
            resolveFirst = r;
          });
        }
        return new Promise((r) => {
          resolveSecond = r;
        });
      },
      getExistingPopoutView: () => mockView,
      setActiveToolkit: () => {},
      setDatasetToolkit: (tkId) => {
        datasetToolkit = tkId;
      },
      setShellVisible: (vis) => {
        shellVisible = vis;
      },
      getActiveFitsPath: () => null,
      onError: (err) => errors.push(err),
    });

    // Rapid cloudy -> null before cloudy finishes loading
    const p1 = activate('cloudy');
    const pNull = activate(null);
    await pNull;
    resolveFirst(mockView);
    await p1;

    assert.equal(datasetToolkit, null, 'stale cloudy load must not overwrite null exit');
    assert.equal(shellVisible, true, 'shell must remain visible after exit');
    assert.deepEqual(setToolkitCalls, [null]);

    // Chunk load rejection is caught cleanly and restores shell
    setToolkitCalls.length = 0;
    const failingActivate = createToolkitPopoutActivator({
      loadRegistry: () => Promise.resolve({ getToolkitById }),
      ensurePopoutView: () => Promise.reject(new Error('network offline')),
      getExistingPopoutView: () => mockView,
      setActiveToolkit: () => {},
      setDatasetToolkit: (tkId) => {
        datasetToolkit = tkId;
      },
      setShellVisible: (vis) => {
        shellVisible = vis;
      },
      getActiveFitsPath: () => null,
      onError: (err) => errors.push(err),
    });

    await failingActivate('cloudy');
    assert.equal(errors.length, 1);
    assert.equal(shellVisible, true);
    assert.equal(datasetToolkit, null);
    assert.ok(resolveSecond === undefined);
  });

  it('injects #cgs-toolkit-popout-styles into every fresh document and after removal', async () => {
    await withDom(async ({ document }) => {
      const view1 = new ToolkitPopoutView();
      document.body.appendChild(view1.el);
      const style1 = document.getElementById('cgs-toolkit-popout-styles');
      assert.ok(style1, 'first document must receive #cgs-toolkit-popout-styles');
      style1.remove();
      assert.equal(document.getElementById('cgs-toolkit-popout-styles'), null);

      const view1b = new ToolkitPopoutView();
      assert.ok(
        document.getElementById('cgs-toolkit-popout-styles'),
        'removing stylesheet and re-instantiating must re-inject #cgs-toolkit-popout-styles',
      );
      view1.destroy();
      view1b.destroy();
    });

    await withDom(async ({ document }) => {
      assert.equal(document.getElementById('cgs-toolkit-popout-styles'), null);
      const view2 = new ToolkitPopoutView();
      document.body.appendChild(view2.el);
      assert.ok(
        document.getElementById('cgs-toolkit-popout-styles'),
        'second fresh document must also receive #cgs-toolkit-popout-styles',
      );
      view2.destroy();
    });
  });

  it('supports download-deck via Blob download and falls back to clipboard when download throws', async () => {
    await withDom(async ({ document }) => {
      const copied: Array<{ text: string; label: string }> = [];
      const view = new ToolkitPopoutView({
        onCopyText: (text, label) => copied.push({ text, label }),
      });
      document.body.appendChild(view.el);
      assert.equal(view.setToolkit('cloudy'), true);
      const spec = getToolkitById('cloudy')!;
      const expectedName = sanitizeDownloadBasename(spec.canonicalDeckFilename);

      const origCreateObjectURL = URL.createObjectURL;
      const origRevokeObjectURL = URL.revokeObjectURL;
      const origCreateElement = document.createElement.bind(document);
      const createdAnchors: Array<{ download: string; href: string; clicked: boolean }> = [];
      const capturedBlobs: Blob[] = [];

      URL.createObjectURL = ((obj: Blob | MediaSource) => {
        capturedBlobs.push(obj as Blob);
        return 'blob:halosight-test-1';
      }) as typeof URL.createObjectURL;
      URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
      document.createElement = ((tagName: string, options?: ElementCreationOptions) => {
        const el = origCreateElement(tagName, options);
        if (tagName.toLowerCase() === 'a') {
          const record = { download: '', href: '', clicked: false };
          el.click = () => {
            record.download = (el as HTMLAnchorElement).download;
            record.href = (el as HTMLAnchorElement).href;
            record.clicked = true;
          };
          createdAnchors.push(record);
        }
        return el;
      }) as typeof document.createElement;

      try {
        view.el.querySelector<HTMLButtonElement>('[data-action="download-deck"]')?.click();
        assert.equal(capturedBlobs.length, 1);
        assert.equal(createdAnchors.length, 1);
        assert.equal(createdAnchors[0].clicked, true);
        assert.equal(createdAnchors[0].download, expectedName);
        assert.equal(createdAnchors[0].href, 'blob:halosight-test-1');
        const downloadedText = await capturedBlobs[0].text();
        assert.equal(downloadedText, view.el.querySelector('[data-slot="deck-preview"]')?.textContent);

        // Clipboard fallback when Blob download throws
        URL.createObjectURL = (() => {
          throw new Error('blob urls disabled');
        }) as typeof URL.createObjectURL;
        view.el.querySelector<HTMLButtonElement>('[data-action="download-deck"]')?.click();
        assert.equal(copied.length, 1);
        assert.equal(copied[0].label, expectedName);
        assert.equal(copied[0].text, downloadedText);
      } finally {
        URL.createObjectURL = origCreateObjectURL;
        URL.revokeObjectURL = origRevokeObjectURL;
        document.createElement = origCreateElement;
        view.destroy();
      }
    });
  });

  it('renders live backend provenance, updates in-place on cache/settings changes, and routes settings action', async () => {
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
    await withDom(async ({ document }) => {
      const openedSettingsFor: string[] = [];
      const view = new ToolkitPopoutView({
        onOpenBackendSettings: (id) => openedSettingsFor.push(id),
      });
      document.body.appendChild(view.el);
      assert.equal(view.setToolkit('cloudy'), true);

      const provBtn = view.el.querySelector<HTMLButtonElement>('[data-slot="backend-provenance"]');
      assert.ok(provBtn, 'ToolkitPopoutView must render backend provenance pill');
      assert.equal(provBtn.dataset.provenance, 'preview');
      assert.equal(provBtn.textContent, 'Built-in Preview');

      provBtn.focus();
      assert.equal(document.activeElement, provBtn);

      setCachedBackendsStatus({
        ok: true,
        env_type: 'system',
        total_packages: 1,
        installed_packages: 1,
        python_executable: '/usr/bin/python3',
        python_version: '3.12.0',
        modes: {},
        packages: [
          {
            id: 'cloudy',
            name: 'CLOUDY',
            toolkit_id: 'cloudy',
            category: 'Photoionization',
            kind: 'cli',
            import_name: 'cloudy',
            pip_package: 'cloudy',
            installed: true,
            version: '23.01',
            install_cmd: 'conda install cloudy',
            mode: 'auto',
            effective_mode: 'upstream',
          },
        ],
      });

      const provBtnAfter = view.el.querySelector<HTMLButtonElement>('[data-slot="backend-provenance"]');
      assert.equal(provBtnAfter, provBtn, 'provenance update must preserve DOM node identity');
      assert.equal(document.activeElement, provBtn, 'provenance update must preserve focus');
      assert.equal(provBtn.dataset.provenance, 'native');
      assert.equal(provBtn.textContent, 'Native Upstream');

      settingsStore.setBackendMode('cloudy', 'preview');
      assert.equal(provBtn.dataset.provenance, 'preview');
      assert.equal(provBtn.textContent, 'Built-in Preview');

      provBtn.click();
      assert.deepEqual(openedSettingsFor, ['cloudy']);

      view.destroy();
    });
    resetBackendsStatusCacheForTests();
    settingsStore.reset();
  });

  it('synchronizes ToolkitPopoutView live across two BroadcastChannel peers', async () => {
    const prevState = store.get();
    const channels = new Map<string, Set<BroadcastChannelLike & { closed?: boolean }>>();
    const factory = (name: string): BroadcastChannelLike => {
      let set = channels.get(name);
      if (!set) {
        set = new Set();
        channels.set(name, set);
      }
      const ch: BroadcastChannelLike & { closed?: boolean } = {
        onmessage: null,
        closed: false,
        postMessage(message: unknown) {
          for (const peer of set!) {
            if (peer !== ch && !peer.closed && peer.onmessage) {
              peer.onmessage({ data: message });
            }
          }
        },
        close() {
          ch.closed = true;
          set!.delete(ch);
        },
      };
      set.add(ch);
      return ch;
    };

    const prevWsFactory = workspaceRouter;
    await withDom(async ({ document }) => {
      const hostRouter = new (workspaceRouter.constructor as typeof import('../../state/workspaceRouter').WorkspaceRouter)({
        initialWorkspace: 'cgm',
        senderId: 'host-window',
        channelFactory: factory,
      });
      prevWsFactory.connectChannel(factory);
      prevWsFactory.announcePresence();

      const hostMgr = new FloatingWindowManager({
        broadcastChannelFactory: factory,
        syncStore: false,
      });
      const popoutMgr = new FloatingWindowManager({
        broadcastChannelFactory: factory,
        syncStore: true,
      });
      hostMgr.startSync();
      popoutMgr.startSync();

      const view = new ToolkitPopoutView();
      document.body.appendChild(view.el);
      assert.equal(view.setToolkit('cloudy'), true);
      assert.equal(view.el.querySelector('[data-slot="sync-label"]')?.textContent, 'Synced (1 window)');

      hostRouter.broadcastState({
        fitsPath: '/tmp/synced_map.fits',
      });
      hostMgr.broadcastSyncState({
        scale: 'ICM',
        sightline: { impactB: 0.77, azimuthDeg: 90, inclinationDeg: 45 },
      });

      assert.equal(view.el.querySelector('[data-slot="kv-scale"]')?.textContent, 'ICM');
      assert.equal(view.el.querySelector('[data-slot="kv-impact"]')?.textContent, '0.77');
      assert.ok(view.el.querySelector('[data-slot="deck-preview"]')?.textContent?.includes('cloudy'));

      hostMgr.dispose();
      popoutMgr.dispose();
      hostRouter.disconnectChannel();
      prevWsFactory.disconnectChannel();
      view.destroy();
    });
    store.selectObject(prevState.activeObject);
    store.patch({
      nativeSnapshots: prevState.nativeSnapshots,
      activeScale: prevState.activeScale,
      theme: prevState.theme,
      ray: prevState.ray,
    });
  });
});
