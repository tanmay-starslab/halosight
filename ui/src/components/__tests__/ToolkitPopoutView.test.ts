import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  resetBackendsStatusCacheForTests,
  setCachedBackendsStatus,
} from '../../lib/backendProvenance';
import { createToolkitPopoutActivator } from '../../lib/toolkitPopoutActivator';
import { getToolkitById } from '../../lib/toolkitRegistry';
import { settingsStore } from '../../state/settings';
import { store } from '../../state/store';
import { workspaceRouter } from '../../state/workspaceRouter';
import { withDom } from '../../test/domHarness';
import type { BackendsStatusPayload } from '../SettingsModal';
import { ToolkitPopoutView } from '../ToolkitPopoutView';

describe('ToolkitPopoutView DOM lifecycle and createToolkitPopoutActivator concurrency', () => {
  it('mounts toolkit companion, updates dynamic slots in-place, routes actions, and cleans up on destroy', async () => {
    const prevState = store.get();
    await withDom(async ({ document }) => {
      resetBackendsStatusCacheForTests();
      settingsStore.reset();
      const launchedLabs: string[] = [];
      const selectedToolkits: string[] = [];
      const copied: Array<{ text: string; label: string }> = [];
      const settingsOpenedFor: string[] = [];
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
        onOpenBackendSettings: (id) => settingsOpenedFor.push(id),
      });
      document.body.appendChild(view.el);

      assert.equal(view.setToolkit('cloudy'), true);
      assert.equal(view.el.classList.contains('active'), true);
      assert.equal(view.el.dataset.toolkitId, 'cloudy');
      assert.equal(view.getActiveToolkit()?.id, 'cloudy');

      const provBtn = view.el.querySelector<HTMLButtonElement>('[data-slot="provenance-pill"]')!;
      const provLabel = view.el.querySelector('[data-slot="provenance-label"]')!;
      assert.ok(provBtn, 'ToolkitPopoutView must render live backend provenance pill');
      assert.equal(provBtn.dataset.provenance, 'preview');
      assert.equal(provLabel.textContent, 'Built-in Preview');

      // Live backend probe updates provenance in-place (preserving button node identity)
      const mockBackends: BackendsStatusPayload = {
        ok: true,
        python_version: '3.12.0',
        python_executable: 'python3',
        env_type: 'venv',
        env_name: 'cgs',
        total_packages: 1,
        installed_packages: 1,
        modes: {},
        packages: [
          {
            id: 'cloudy',
            toolkit_id: 'cloudy',
            name: 'CLOUDY',
            category: 'Photoionization',
            kind: 'binary',
            import_name: 'cloudy',
            pip_package: 'cloudy',
            installed: true,
            version: '23.01',
            mode: 'auto',
            install_cmd: 'conda install -c conda-forge cloudy',
          },
        ],
      };
      setCachedBackendsStatus(mockBackends);
      assert.equal(view.el.querySelector('[data-slot="provenance-pill"]'), provBtn);
      assert.equal(provBtn.dataset.provenance, 'native');
      assert.equal(provLabel.textContent, 'Native Upstream');

      // Settings backend mode change updates provenance live
      settingsStore.setBackendMode('cloudy', 'preview');
      assert.equal(provBtn.dataset.provenance, 'preview');
      assert.equal(provLabel.textContent, 'Built-in Preview');

      provBtn.click();
      assert.deepEqual(settingsOpenedFor, ['cloudy']);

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
      setCachedBackendsStatus(null);
      resetBackendsStatusCacheForTests();
      settingsStore.reset();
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
});
