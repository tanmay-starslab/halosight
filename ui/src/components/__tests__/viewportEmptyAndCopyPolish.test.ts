import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import { CommandPalette } from '../CommandPalette';
import { LabsHubModal } from '../LabsHubModal';
import { StudioWorkspace } from '../StudioWorkspace';
import { TopHeader } from '../TopHeader';
import { Viewport3D } from '../Viewport3D';
import { store } from '../../state/store';
import { WORKSPACES, workspaceRouter } from '../../state/workspaceRouter';
import { withDom } from '../../test/domHarness';

const repoFile = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

function attachTrustedIframeWin(iframe: HTMLIFrameElement): unknown {
  const existing = iframe.contentWindow;
  if (existing) return existing;
  const trustedWin = { postMessage: () => {} };
  Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });
  return trustedWin;
}

function currentLoadId(iframe: HTMLIFrameElement): number {
  try {
    const raw = new URL(iframe.src, 'http://localhost:5173').searchParams.get('load_id');
    const n = Number(raw);
    return Number.isFinite(n) ? n : 1;
  } catch {
    return 1;
  }
}

function dispatchIframeMsg(
  win: Window,
  iframe: HTMLIFrameElement,
  data: Record<string, unknown>,
): void {
  const source = attachTrustedIframeWin(iframe);
  const origin = win.location.origin;
  const payload = 'loadId' in data ? data : { ...data, loadId: currentLoadId(iframe) };
  const ev = new win.MessageEvent('message', {
    data: payload,
    origin,
    source: source as never,
  });
  win.dispatchEvent(ev as never);
}

describe('#2939 & #2940: 3D empty states, simpler File menu labels, and Studio vs Labs Hub copy', () => {
  it('Viewport3D hides inert toolbars and shows actionable WebGL-missing, dependency-error, and no-data empty states', async () => {
    await withDom(async ({ window, document }) => {
      const prevWs = workspaceRouter.getActive();
      const prevState = store.get();
      // Configure a hosted ion field so cloudyGridBadgeEl is eligible when volume data is ready
      store.patch({
        activeObject: {
          ...prevState.activeObject,
          id: 'hosted-tng50',
          vizBaseUrl: 'https://example.test/viz/',
          vizManifestUrl: 'https://example.test/viz/manifest_v2.json',
        },
        activeField: 'OVI',
        renderMode: 'volume',
      });
      let openedSnapshot = 0;
      const vp = new Viewport3D({
        onOpenLocalSnapshot: () => {
          openedSnapshot += 1;
        },
      });
      document.body.appendChild(vp.el);

      try {
        const iframe = vp.el.querySelector<HTMLIFrameElement>('iframe')!;
        const pill = vp.el.querySelector<HTMLElement>('.cgs-cam-preset-pill')!;
        const rsRoot = vp.el.querySelector<HTMLElement>('[data-render-studio]')!;
        assert.ok(iframe, 'iframe must mount');
        assert.ok(pill, 'camera preset pill must mount');
        assert.ok(rsRoot, 'Render Studio toggle root must mount');
        assert.equal(vp.getEmptyState(), null);
        assert.equal(pill.hidden, false);
        assert.equal(rsRoot.hidden, false);

        // 1. WebGL2 missing -> hide inert toolbars, preserve diagnostic, resolve readyWaiters(false)
        const waitWebgl = vp.waitForReady(2000);
        const webglDiag = '3D view needs WebGL2, which this browser does not provide.';
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          webgl2: false,
          reason: 'no-webgl',
          message: webglDiag,
          hasVolumeData: false,
        });
        assert.equal(await waitWebgl, false, 'waitForReady must resolve false when WebGL2 is missing');

        assert.equal(vp.getEmptyState(), 'no-webgl');
        assert.equal(pill.hidden, true, 'camera preset pill must hide when WebGL2 is missing');
        assert.equal(window.getComputedStyle(pill as never).display, 'none');
        assert.equal(rsRoot.hidden, true, 'Render Studio toggle must hide when WebGL2 is missing');

        const emptyEl = vp.el.querySelector<HTMLElement>('[data-slot="v3d-empty-state"]')!;
        assert.ok(emptyEl && !emptyEl.hidden, 'empty state must be visible');
        assert.equal(emptyEl.getAttribute('role'), 'status');
        assert.equal(emptyEl.dataset.emptyReason, 'no-webgl');
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-title"]')?.textContent,
          '3D View needs WebGL2',
        );
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-body"]')?.textContent,
          webglDiag,
        );
        assert.equal(
          emptyEl.querySelector('[data-action="empty-open-snapshot"]'),
          null,
          'WebGL-missing state must not offer Open Snapshot button when WebGL itself is absent',
        );

        emptyEl.querySelector<HTMLButtonElement>('[data-action="empty-open-spectra"]')?.click();
        assert.equal(workspaceRouter.getActive(), 'spectra');
        emptyEl.querySelector<HTMLButtonElement>('[data-action="empty-open-2d-maps"]')?.click();
        assert.equal(workspaceRouter.getActive(), 'fits');

        // 2. Three.js CDN load failure -> distinguish from missing WebGL2 and preserve diagnostic
        const waitDep = vp.waitForReady(2000);
        const cdnDiag = 'Could not load three.js 0.169.0 from cdn.jsdelivr.net (Failed to fetch).';
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          webgl2: false,
          message: cdnDiag,
          hasVolumeData: false,
        });
        assert.equal(await waitDep, false, 'waitForReady must resolve false on dependency failure');
        assert.equal(vp.getEmptyState(), 'dependency-error');
        assert.equal(emptyEl.dataset.emptyReason, 'dependency-error');
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-title"]')?.textContent,
          '3D View failed to load',
        );
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-body"]')?.textContent,
          cdnDiag,
        );
        assert.equal(
          emptyEl.querySelector('[data-action="empty-open-snapshot"]'),
          null,
          'dependency-error state must not offer Open Snapshot button',
        );

        // 3. WebGL2 present but no volume data -> show no-data state with Open Snapshot action
        //    and keep cloudyGridBadgeEl + lodHudEl hidden while emptyStateReason !== null
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          webgl2: true,
          hasVolumeData: false,
        });
        assert.equal(vp.getEmptyState(), 'no-data');
        assert.equal(pill.hidden, true, 'camera preset pill must hide when no volume data is loaded');
        assert.equal(rsRoot.hidden, true, 'Render Studio toggle must hide when no volume data is loaded');

        // Trigger syncCloudyGridBadge & updateLodHud while empty state is active
        store.patch({ cloudyModel: 'c23-fg20' });
        dispatchIframeMsg(window, iframe, {
          type: 'cgs:lod-stage',
          stage: 'streaming_128',
          label: '128^3',
          tooltip: 'Streaming',
          progress: 0.5,
          settled: false,
        });
        const badgeWhileEmpty = vp.el.querySelector<HTMLElement>('[data-slot="cloudy-grid-badge"]');
        if (badgeWhileEmpty) {
          assert.equal(badgeWhileEmpty.hidden, true, 'cloudyGridBadgeEl must stay hidden during empty state');
        }
        const lodWhileEmpty = vp.el.querySelector<HTMLElement>('.cgs-lod-hud:not([data-slot="cloudy-grid-badge"])');
        if (lodWhileEmpty) {
          assert.equal(lodWhileEmpty.hidden, true, 'lodHudEl must stay hidden during empty state');
        }

        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-title"]')?.textContent,
          'No 3D volume data',
        );
        const snapBtn = emptyEl.querySelector<HTMLButtonElement>('[data-action="empty-open-snapshot"]');
        assert.ok(snapBtn, 'no-data state must offer Open Snapshot button');
        snapBtn.click();
        assert.equal(openedSnapshot, 1);

        // 4. Valid ready state restores toolbars, hides empty state, and re-syncs cloudyGridBadgeEl
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          webgl2: true,
          hasVolumeData: true,
        });
        assert.equal(vp.getEmptyState(), null);
        assert.equal(emptyEl.hidden, true);
        assert.equal(pill.hidden, false);
        assert.equal(rsRoot.hidden, false);
        const badgeAfterRecover = vp.el.querySelector<HTMLElement>('[data-slot="cloudy-grid-badge"]');
        assert.ok(badgeAfterRecover, 'cloudyGridBadgeEl must be created/synced on recovery');
        assert.equal(badgeAfterRecover.hidden, false, 'cloudyGridBadgeEl must unhide after empty state clears');

        // 5. Explicit cgs:viewport-empty message triggers empty state and resolves readyWaiters(false)
        //    (waitForReady only checks readyWaiters when iframeReady is false)
        dispatchIframeMsg(window, iframe, {
          type: 'cgs-unified3d-ready',
          webgl2: false,
          hasVolumeData: false,
        });
        const waitEmpty = vp.waitForReady(2000);
        dispatchIframeMsg(window, iframe, {
          type: 'cgs:viewport-empty',
          reason: 'no-data',
          message: 'Custom no-data detail',
        });
        assert.equal(await waitEmpty, false, 'cgs:viewport-empty must resolve readyWaiters with false');
        assert.equal(vp.getEmptyState(), 'no-data');
        assert.equal(emptyEl.hidden, false);
        assert.equal(
          emptyEl.querySelector('[data-slot="v3d-empty-body"]')?.textContent,
          'Custom no-data detail',
        );
      } finally {
        vp.dispose();
        store.patch({
          activeObject: prevState.activeObject,
          activeField: prevState.activeField,
          renderMode: prevState.renderMode,
          cloudyModel: prevState.cloudyModel,
        });
        workspaceRouter.setActive(prevWs);
      }
    });
  });

  it('portals/{cgm,icm,igm,ism}/js/viewer3d.js and applyUnified3dEmptyState distinguish WebGL2 missing, Three.js CDN failure, and standalone !manifest', async () => {
    const bridgeUrl = pathToFileURL(resolve(process.cwd(), '..', 'portals/shared/js/studioHostBridge.js')).href;
    const { applyUnified3dEmptyState, renderUnified3dEmptyState } = (await import(bridgeUrl)) as {
      applyUnified3dEmptyState: (v: unknown, opts: Record<string, unknown>) => boolean;
      renderUnified3dEmptyState: (root: unknown, reason: string, title: string, body: string) => void;
    };

    const html = repoFile('portals/unified3d/index.html');
    assert.match(html, /applyUnified3dEmptyState/);
    assert.match(html, /renderUnified3dEmptyState/);

    const win = new Window({ url: 'http://localhost:5173/portals/unified3d/index.html' });
    try {
      win.document.write(html.replace(/<script\b[\s\S]*?<\/script>/gi, ''));
      win.document.close();

      const rail = win.document.getElementById('v3d-left-rail');
      const root = win.document.getElementById('v3d-root') ?? win.document.body;
      assert.ok(rail, '#v3d-left-rail must exist');

      // 1. Missing WebGL2
      const posted: Array<Record<string, unknown>> = [];
      const handledNoWebgl = applyUnified3dEmptyState(
        {
          webgl2: false,
          reason: 'no-webgl',
          message: '3D view needs WebGL2, which this browser does not provide.',
        },
        {
          root,
          docEl: win.document.documentElement,
          isEmbeddedStudio: true,
          mode: 'hosted',
          snapshot: '123',
          halfKpc: 200,
          postToParent: (p: Record<string, unknown>) => posted.push(p),
        },
      );
      assert.equal(handledNoWebgl, true);
      assert.equal(win.document.documentElement.dataset.webglMissing, '1');
      assert.equal(win.document.documentElement.dataset.viewportEmpty, undefined);
      assert.equal(win.getComputedStyle(rail as never).display, 'none');
      assert.equal(root.querySelector('.v3d-empty-title')?.textContent, '3D View needs WebGL2');
      assert.equal(
        root.querySelector('.v3d-empty-body')?.textContent,
        '3D view needs WebGL2, which this browser does not provide.',
      );
      assert.equal(posted[0]?.webgl2, false);
      assert.equal(posted[0]?.reason, 'no-webgl');
      assert.equal(
        posted[0]?.message,
        '3D view needs WebGL2, which this browser does not provide.',
      );

      // 2. Three.js CDN failure (even without explicit reason field, detected via message)
      posted.length = 0;
      const cdnMsg = 'Could not load three.js 0.169.0 from cdn.jsdelivr.net (net::ERR_NAME_NOT_RESOLVED). The Spectra tab and the numeric ray form still work.';
      const handledCdn = applyUnified3dEmptyState(
        {
          webgl2: false,
          message: cdnMsg,
        },
        {
          root,
          docEl: win.document.documentElement,
          isEmbeddedStudio: true,
          mode: 'hosted',
          snapshot: '123',
          halfKpc: 200,
          postToParent: (p: Record<string, unknown>) => posted.push(p),
        },
      );
      assert.equal(handledCdn, true);
      assert.equal(win.document.documentElement.dataset.webglMissing, undefined, 'CDN failure must not set data-webgl-missing');
      assert.equal(win.document.documentElement.dataset.viewportEmpty, '1');
      assert.equal(win.getComputedStyle(rail as never).display, 'none');
      assert.equal(
        root.querySelector('.v3d-empty-state')?.getAttribute('data-empty-reason'),
        'dependency-error',
      );
      assert.equal(root.querySelector('.v3d-empty-title')?.textContent, '3D View failed to load');
      assert.equal(root.querySelector('.v3d-empty-body')?.textContent, cdnMsg);
      assert.equal(posted[0]?.webgl2, true, 'CDN failure must not claim webgl2: false');
      assert.equal(posted[0]?.reason, 'dependency-error');
      assert.equal(posted[0]?.message, cdnMsg);

      // 3. Standalone !v.manifest replaces top-left .v3d-msg with centered .v3d-empty-state card
      posted.length = 0;
      root.innerHTML = '<div class="v3d"><div class="v3d-ov v3d-msg">3D data not available (404).</div></div>';
      const handledNoData = applyUnified3dEmptyState(
        {
          webgl2: true,
          manifest: null,
        },
        {
          root,
          docEl: win.document.documentElement,
          isEmbeddedStudio: false,
          mode: 'hosted',
          snapshot: '123',
          halfKpc: 200,
          postToParent: (p: Record<string, unknown>) => posted.push(p),
        },
      );
      assert.equal(handledNoData, true);
      assert.equal(win.document.documentElement.dataset.viewportEmpty, '1');
      assert.equal(root.querySelector('.v3d-msg'), null, 'standalone !manifest must replace top-left .v3d-msg');
      assert.equal(root.querySelector('.v3d-empty-title')?.textContent, 'No 3D volume data');
      assert.equal(root.querySelector('.v3d-empty-body')?.textContent, '3D data not available (404).');
      assert.equal(posted[0]?.hasVolumeData, false);
      assert.equal(posted[0]?.message, '3D data not available (404).');

      // An opened file the server no longer holds: what to do, not a status code
      root.innerHTML = '<div class="v3d-msg">3D data not available (viz manifest: HTTP 409).</div>';
      applyUnified3dEmptyState({ webgl2: true, manifest: null }, { root, mode: 'local' });
      assert.equal(root.querySelector('.v3d-empty-body')?.textContent, 'This file is no longer open. Open it again.');

      // 4. Shared renderUnified3dEmptyState works directly for mount catch fallback
      renderUnified3dEmptyState(root, 'no-data', 'No 3D volume data', 'Fallback catch detail');
      assert.equal(root.querySelector('.v3d-empty-body')?.textContent, 'Fallback catch detail');
    } finally {
      void win.close();
    }

    // 5. Verify all four portal viewer3d.js files tag missing WebGL2 vs Three.js CDN failure with distinct reasons
    const esbuildUrl = pathToFileURL(resolve(process.cwd(), 'node_modules/esbuild/lib/main.js')).href;
    const { build: esbuild } = (await import(esbuildUrl)) as {
      build: typeof import('esbuild').build;
    };
    const portalsDir = resolve(process.cwd(), '..', 'portals');
    const sharedJsDir = join(portalsDir, 'shared/js');
    const tmpDir = mkdtempSync(join(tmpdir(), 'cgs-v3d-stub-'));
    try {
      await withDom(async ({ document }) => {
        for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
          const entry = join(portalsDir, portal, 'js/viewer3d.js');
          const outFile = join(tmpDir, `${portal}-viewer3d.mjs`);
          await esbuild({
            entryPoints: [entry],
            outfile: outFile,
            bundle: true,
            format: 'esm',
            platform: 'node',
            target: 'node20',
            external: ['three', 'three/*'],
            plugins: [
              {
                name: 'portal-shared-fallback',
                setup(buildApi) {
                  buildApi.onResolve({ filter: /^\.\.?\// }, (args) => {
                    const clean = args.path.split('?')[0];
                    const direct = resolve(args.resolveDir || dirname(args.importer), clean);
                    if (existsSync(direct)) return { path: direct };
                    const portalRel = resolve(portalsDir, clean.replace(/^\.\.\//, ''));
                    if (existsSync(portalRel)) return { path: portalRel };
                    const base = clean.split('/').pop()!;
                    const portalJs = join(portalsDir, portal, 'js', base);
                    if (existsSync(portalJs)) return { path: portalJs };
                    const shared = join(sharedJsDir, base);
                    if (existsSync(shared)) return { path: shared };
                    return { path: args.path, external: true };
                  });
                },
              },
            ],
            logLevel: 'silent',
          });
          const mod = (await import(pathToFileURL(outFile).href)) as {
            mount: (root: Element, app: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<{
              webgl2: boolean;
              reason?: string;
              message?: string;
              dispose: () => void;
            }>;
          };
          const hostA = document.createElement('div');
          document.body.appendChild(hostA);
          const stubNoWebgl = await mod.mount(hostA, { config: { three: '0.169.0' } }, { webgl2: false });
          try {
            assert.equal(stubNoWebgl.webgl2, false, `${portal}: stub webgl2 must be false`);
            assert.equal(stubNoWebgl.reason, 'no-webgl', `${portal}: missing WebGL2 must have reason no-webgl`);
            assert.match(stubNoWebgl.message ?? '', /WebGL2/i);
          } finally {
            stubNoWebgl.dispose();
            hostA.remove();
          }

          const hostB = document.createElement('div');
          document.body.appendChild(hostB);
          // In Node without importmap, dynamic import("three") rejects, exercising the real CDN failure catch path
          const stubCdnErr = await mod.mount(hostB, { config: { three: '0.169.0' } }, { webgl2: true });
          try {
            assert.equal(stubCdnErr.webgl2, false, `${portal}: CDN stub keeps webgl2: false for portal app.js compat`);
            assert.equal(
              stubCdnErr.reason,
              'dependency-error',
              `${portal}: failed three.js import must have reason dependency-error`,
            );
            assert.match(stubCdnErr.message ?? '', /Could not load three\.js 0\.169\.0 from cdn\.jsdelivr\.net/);
          } finally {
            stubCdnErr.dispose();
            hostB.remove();
          }
        }
      });
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('TopHeader uses simpler File menu labels while keeping every command intact', async () => {
    await withDom(({ document }) => {
      const fired: string[] = [];
      const header = new TopHeader({
        onRecenter: () => fired.push('recenter'),
        onExportCsv: () => fired.push('export-csv'),
        onSavePng: () => fired.push('save-png'),
        onToggleHandsFree: () => fired.push('hands-free'),
        onOpenUniversalImporter: () => fired.push('importer'),
        onOpenRemoteCompute: () => fired.push('remote'),
        onOpenFigureComposer: () => fired.push('composer'),
        onOpenVoInterop: () => fired.push('vo'),
        onOpenMacroRecorder: () => fired.push('macro'),
        onOpenProjectBundler: () => fired.push('bundler'),
        onExportFigure: () => fired.push('export-figure'),
        onExportSession: () => fired.push('export-session'),
        onCopyLink: () => fired.push('copy-link'),
        onOpenSettings: () => fired.push('settings'),
        onOpenLabsHub: () => fired.push('labs-hub'),
      });
      document.body.appendChild(header.el);

      try {
        const expectedFileLabels: Record<string, string> = {
          'open-hdf5': 'Open Snapshot…',
          'open-dreams': 'DREAMS Project',
          'open-universal-importer': 'Import Simulation…',
          'open-remote-compute': 'Remote Cluster…',
          'export-csv': 'Export Spectrum (CSV)',
          'save-png': 'Save 3D Snapshot (PNG)',
          'open-figure-composer': 'Figure Composer…',
          'open-vo-interop': 'Send to Astronomy Tools…',
          'open-macro-recorder': 'Python & Jupyter Macro…',
          'toggle-notebook-console': 'Python Console',
          'open-project-bundler': 'Save Project Bundle…',
          'export-figure': 'Export Figure…',
          'export-session': 'Save / Load Session…',
          'copy-link': 'Copy Link',
          'open-settings': 'Settings…',
          'check-updates': 'Check for Updates…',
        };

        const fileMenu = header.el.querySelector('[data-dropdown="file"]')!;
        for (const [cmd, label] of Object.entries(expectedFileLabels)) {
          const item = fileMenu.querySelector<HTMLButtonElement>(`[data-cmd="${cmd}"]`);
          assert.ok(item, `File menu must retain [data-cmd="${cmd}"]`);
          assert.equal(item.querySelector('span')?.textContent, label, `File menu ${cmd} label`);
        }

        const viewSettings = header.el.querySelector('[data-dropdown="view"] [data-cmd="open-settings"] span');
        assert.equal(viewSettings?.textContent, 'Settings…');

        // Verify actions still fire without removing any feature
        for (const cmd of [
          'open-universal-importer',
          'open-remote-compute',
          'open-figure-composer',
          'open-vo-interop',
          'open-macro-recorder',
          'open-project-bundler',
          'export-figure',
          'export-session',
          'copy-link',
          'open-labs-hub',
        ]) {
          header.el.querySelector<HTMLButtonElement>(`[data-cmd="${cmd}"]`)?.click();
        }
        assert.deepEqual(fired, [
          'importer',
          'remote',
          'composer',
          'vo',
          'macro',
          'bundler',
          'export-figure',
          'export-session',
          'copy-link',
          'labs-hub',
        ]);
      } finally {
        header.destroy();
      }
    });
  });

  it('distinguishes Studio Workspace from Labs Hub clearly with zero forbidden separators or buzzwords', async () => {
    await withDom(({ document }) => {
      const studioMeta = WORKSPACES.find((w) => w.id === 'studio')!;
      assert.ok(studioMeta, 'studio workspace metadata must exist');
      assert.equal(studioMeta.label, 'Studio');
      assert.doesNotMatch(studioMeta.description, /Labs Hub|Dual-Engine/);

      const studio = new StudioWorkspace({ actions: {} });
      const hub = new LabsHubModal({});
      const palette = new CommandPalette(() => {});
      document.body.append(studio.el, hub.el, palette.el);

      try {
        const studioSub = studio.el.querySelector('.cgs-studio-subtitle')?.textContent ?? '';
        assert.ok(studioSub.includes('Open Labs in the top bar for standalone toolkits'));
        assert.doesNotMatch(studioSub, /simulation toolkits|dual-engine/i);

        const hubTitle = hub.el.querySelector('#labs-hub-title')?.textContent ?? '';
        assert.equal(hubTitle, 'Labs Hub');

        const paletteInput = palette.el.querySelector<HTMLInputElement>('input')!;
        paletteInput.value = 'labs hub';
        paletteInput.dispatchEvent(new Event('input', { bubbles: true }));
        const titles = Array.from(palette.el.querySelectorAll('.palette-row-title')).map((el) => el.textContent);
        assert.ok(titles.includes('Labs Hub'));
      } finally {
        studio.destroy();
        hub.destroy();
        palette.el.remove();
      }
    });
  });
});
