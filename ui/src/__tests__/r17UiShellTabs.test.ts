import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { Viewport3D } from '../components/Viewport3D';
import { CATALOG_OBJECTS } from '../data/catalog';
import {
  buildWorkspaceHash,
  parseWorkspaceHash,
  resolveInitialLayoutMode,
  StudioStore,
  store,
} from '../state/store';
import { withDom } from '../test/domHarness';

const readUi = (...parts: string[]) => readFileSync(resolve(process.cwd(), ...parts), 'utf8');

function attachMockIframeWindow(
  iframe: HTMLIFrameElement,
  posted: Array<Record<string, unknown>>,
): Window {
  const mockWin = {
    postMessage: (payload: Record<string, unknown>) => posted.push(payload),
  } as unknown as Window;
  Object.defineProperty(iframe, 'contentWindow', {
    value: mockWin,
    configurable: true,
  });
  return mockWin;
}

describe('Audit R17 (#1838) — ui.shell.tabs lifecycle, routing, presets, and accessibility', () => {
  it('Finding 1: Viewport3D defers iframe mount on non-3D boots and defers scheduleReload() while hidden', async () => {
    await withDom(
      async ({ window, document }) => {
        const prevObj = store.get().activeObject;
        const prevField = store.get().activeField;
        const prevCloudy = store.get().cloudyModel;
        const prevUiMode = store.get().uiMode;
        store.setUiMode('research');

        const vp = new Viewport3D({ deferInitialMount: true });
        document.body.appendChild(vp.el);

        try {
          assert.equal(vp.isPaneVisible(), false);
          assert.equal(
            vp.el.querySelector('iframe'),
            null,
            'Deferred Viewport3D must not mount an iframe during non-3D boot',
          );

          // Store changes while unmounted must not eagerly mount the iframe
          const altObj = CATALOG_OBJECTS.find((o) => o.id !== prevObj.id) ?? CATALOG_OBJECTS[0];
          store.selectObject(altObj);
          store.patch({ activeField: 'OVI' });
          assert.equal(vp.el.querySelector('iframe'), null);

          // Switching back to cgm mounts the iframe once with the latest activeField & object
          vp.setPaneVisible(true);
          assert.equal(vp.isPaneVisible(), true);
          const iframe = vp.el.querySelector('iframe') as HTMLIFrameElement | null;
          assert.ok(iframe, 'setPaneVisible(true) must lazily mount the 3D iframe');

          const posted: Array<Record<string, unknown>> = [];
          const iframeWin = attachMockIframeWindow(iframe, posted);
          const loadId = Number(
            new URL(iframe.src, 'http://localhost:5173/').searchParams.get('load_id'),
          );
          window.dispatchEvent(
            new window.MessageEvent('message', {
              data: { type: 'cgs-unified3d-ready', loadId },
              origin: 'http://localhost:5173',
              source: iframeWin as never,
            }),
          );
          assert.ok(
            posted.some((m) => m.type === 'cgs:set-species' && m.species === 'OVI'),
            'Lazy mount must sync activeField changes made while hidden',
          );

          // Switching away from cgm pauses rendering and defers object reloads until returning
          posted.length = 0;
          const initialSrc = iframe.src;
          vp.setPaneVisible(false);
          assert.ok(
            posted.some((m) => m.type === 'cgs:set-render-paused' && m.paused === true),
          );

          posted.length = 0;
          store.selectObject(prevObj);
          store.patch({ cloudyModel: prevCloudy === 'c17-fg11' ? 'c23-fg20' : 'c17-fg11' });
          await new Promise((r) => setTimeout(r, 90));
          assert.equal(
            posted.some((m) => m.type === 'cgs-cancel-load'),
            false,
            'Object/cloudyModel change while hidden must not trigger cgs-cancel-load offscreen',
          );
          assert.equal(
            iframe.src,
            initialSrc,
            'Object/cloudyModel change while hidden must not reload iframe src until returning to cgm',
          );

          // Returning to cgm triggers the deferred reload and resumes rendering
          vp.setPaneVisible(true);
          assert.ok(
            posted.some((m) => m.type === 'cgs-cancel-load'),
            'Returning to cgm must start the deferred reload',
          );
          assert.ok(
            posted.some((m) => m.type === 'cgs:set-render-paused' && m.paused === false),
          );
          await new Promise((r) => setTimeout(r, 90));
          assert.notEqual(iframe.src, initialSrc, 'Deferred reload must update iframe src after debounce');
        } finally {
          vp.dispose();
          store.selectObject(prevObj);
          store.patch({ activeField: prevField, cloudyModel: prevCloudy });
          store.setUiMode(prevUiMode);
        }
      },
      { url: 'http://localhost:5173/?workspace=fits' },
    );

    const mainSrc = readUi('src/main.ts');
    assert.match(mainSrc, /deferInitialMount:\s*shouldDefer3dMount/);
    assert.match(mainSrc, /Boolean\(initialToolkitOnBoot\)\s*\|\|\s*initialWsOnBoot !== 'cgm'\s*\|\|\s*initialSpectraBoot/);
    assert.match(mainSrc, /setShellVisible:\s*\(visible\)\s*=>\s*\{[\s\S]*?viewport\.setPaneVisible\(false\)/);
  });

  it('Finding 2: ?workspace=cgm#layout=spectra does not hijack back to spectra, StudioStore normalizes layout, and main.ts handles popstate/returnToMainWindow', async () => {
    // ?workspace=cgm#layout=spectra must NOT resolve layoutMode to 'spectra'
    assert.equal(
      resolveInitialLayoutMode({
        hashLayoutMode: 'spectra',
        savedLayoutMode: '3d',
        search: '?workspace=cgm',
      }),
      '3d',
    );
    assert.equal(
      resolveInitialLayoutMode({
        hashLayoutMode: 'split',
        savedLayoutMode: '3d',
        search: '?workspace=cgm',
      }),
      'split',
    );
    assert.equal(
      resolveInitialLayoutMode({
        hashLayoutMode: 'spectra',
        savedLayoutMode: '3d',
        search: '',
      }),
      'spectra',
    );
    assert.equal(
      resolveInitialLayoutMode({
        hashLayoutMode: '3d',
        savedLayoutMode: '3d',
        search: '?tab=spectra',
      }),
      'spectra',
    );

    await withDom(
      () => {
        const s = new StudioStore();
        assert.equal(s.get().layoutMode, 'spectra');
        s.normalizeLayoutForWorkspace('cgm');
        assert.equal(
          s.get().layoutMode,
          '3d',
          'Returning to cgm must normalize stale spectra layoutMode back to 3d',
        );
        s.patch({ layoutMode: 'split' });
        s.normalizeLayoutForWorkspace('cgm');
        assert.equal(s.get().layoutMode, 'split', 'Explicit split layoutMode must be preserved on cgm');
      },
      { url: 'http://localhost:5173/?workspace=spectra' },
    );

    const mainSrc = readUi('src/main.ts');
    assert.match(mainSrc, /listenWindow\('popstate'/);
    assert.match(mainSrc, /hasExplicitWorkspaceInSearch\(window\.location\.search\)/);
    assert.match(
      mainSrc,
      /returnToMainWindow[\s\S]*?const nextUrl = activeWs !== 'cgm' \? buildWorkspaceUrl\(activeWs, cleanUrl\) : cleanUrl;/,
    );
    assert.match(mainSrc, /listenWindow\('hashchange',[\s\S]*?store\.applyHashNavigation\(\)/);
  });

  it('Finding 3: buildWorkspaceHash round-trips swapPanes and applyWorkspacePreset/right-pane actions activate visible workspace', () => {
    const hashSwapped = buildWorkspaceHash({
      scale: 'CGM',
      objectId: 'tng50_0',
      layoutMode: 'split',
      theme: 'dark',
      swapPanes: true,
    });
    assert.ok(hashSwapped.endsWith('&swap=1'));
    assert.deepEqual(parseWorkspaceHash(hashSwapped), {
      scale: 'CGM',
      objectId: 'tng50_0',
      layoutMode: 'split',
      theme: 'dark',
      swapPanes: true,
    });

    const hashNormal = buildWorkspaceHash({
      scale: 'CGM',
      objectId: 'tng50_0',
      layoutMode: 'split',
      theme: 'dark',
      swapPanes: false,
    });
    assert.equal(hashNormal.includes('swap='), false);

    const prevSwap = store.get().swapPanes;
    try {
      store.patch({ swapPanes: true });
      assert.ok(store.getShareableHash().includes('&swap=1'));
    } finally {
      store.patch({ swapPanes: prevSwap });
    }

    const mainSrc = readUi('src/main.ts');
    assert.match(
      mainSrc,
      /applyWorkspacePreset[\s\S]*?const targetWs: WorkspaceId = preset\.layoutMode === 'spectra' \? 'spectra' : 'cgm';[\s\S]*?activateWorkspace\(targetWs\)/,
    );
    for (const fnName of [
      'openIonZoomFromHub',
      'selectObservatoryPresetAndView',
      'switchCloudyIonizationModel',
      'onToggleSightlineFinder',
      'onCastLocalSurvey',
      'restoreUndoSnapshot',
      "case 'menu:tab-analysis':",
    ]) {
      const idx = mainSrc.indexOf(fnName);
      assert.ok(idx >= 0, `Expected ${fnName} in main.ts`);
      assert.match(
        mainSrc.slice(idx, idx + 900),
        /ensureSplitWorkspaceVisible\(/,
        `${fnName} must activate split/cgm workspace when leaving fits/studio`,
      );
    }
  });

  it('Finding 4: main.ts mounts tabpanel placeholders for lazy fits/studio panels and studio.css draws horizontal divider hairline <=820px', () => {
    const mainSrc = readUi('src/main.ts');
    assert.match(mainSrc, /createLazyPanelPlaceholder\('fits'/);
    assert.match(mainSrc, /createLazyPanelPlaceholder\(\s*'studio'/);
    assert.match(mainSrc, /fitsPanelPlaceholder\.replaceWith\(fw\.el\)/);
    assert.match(mainSrc, /studioPanelPlaceholder\.replaceWith\(sw\.el\)/);

    const studioCss = readUi('src/styles/studio.css');
    const mediaStart = studioCss.indexOf('@media (max-width: 820px)');
    assert.ok(mediaStart > 0);
    const mediaBlock = studioCss.slice(mediaStart, mediaStart + 1400);
    assert.match(
      mediaBlock,
      /\.split-divider::after\s*\{[^}]*top:\s*4px;[^}]*bottom:\s*auto;[^}]*left:\s*0;[^}]*right:\s*0;[^}]*width:\s*auto;[^}]*height:\s*1px;/,
    );
  });
});
