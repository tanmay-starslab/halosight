import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { SpectraPane } from '../components/SpectraPane';
import { Viewport3D } from '../components/Viewport3D';
import {
  bindPaletteLoaderToStore,
  createResilientAsyncCache,
} from '../lib/mainLifecycleGuards';
import { ModalManager } from '../state/modalManager';
import { store, StudioStore } from '../state/store';
import { withDom } from '../test/domHarness';

const readUi = (rel: string): string => readFileSync(resolve(process.cwd(), rel), 'utf8');

describe('Audit R11 (#1773) — UI shell resilience, postMessage trust, and lifecycle cleanup', () => {
  it('Finding 1a: rejecting CommandPalette import resets paletteOpen, unlocks shortcuts, emits zero unhandled rejections, and allows recovery', async () => {
    const testStore = new StudioStore();
    const modalManager = new ModalManager();
    modalManager.register({
      id: 'palette',
      isOpen: () => testStore.get().paletteOpen,
      close: () => testStore.patch({ paletteOpen: false }),
    });

    let shouldFail = true;
    let loadAttempts = 0;
    const toastErrors: string[] = [];

    const cache = createResilientAsyncCache(async () => {
      loadAttempts += 1;
      if (shouldFail) {
        throw new Error('chunk 404: CommandPalette');
      }
      return { loaded: true };
    });

    const ensurePaletteLoaded = () =>
      cache.get().catch((err) => {
        if (testStore.get().paletteOpen) {
          testStore.patch({ paletteOpen: false });
        }
        toastErrors.push(err instanceof Error ? err.message : String(err));
        throw err;
      });

    const unsub = bindPaletteLoaderToStore(testStore, ensurePaletteLoaded);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      testStore.patch({ paletteOpen: true });
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(loadAttempts, 1);
      assert.equal(
        testStore.get().paletteOpen,
        false,
        'paletteOpen must reset to false when CommandPalette chunk fails',
      );
      assert.equal(
        modalManager.shouldSuppressGlobalShortcuts(),
        false,
        'Global shortcuts must not remain locked out after failed palette load',
      );
      assert.equal(toastErrors.length, 1);
      assert.equal(unhandled.length, 0, 'Must emit zero unhandled rejections');

      // Recover and retry
      shouldFail = false;
      testStore.patch({ paletteOpen: true });
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(loadAttempts, 2);
      assert.equal(
        testStore.get().paletteOpen,
        true,
        'Recovered CommandPalette load must keep paletteOpen true',
      );
      assert.equal(unhandled.length, 0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      unsub();
    }
  });

  it('Finding 1b: createResilientAsyncCache clears rejected FloatingWindowManager promise and succeeds on retry', async () => {
    let failNext = true;
    let calls = 0;
    let startedSync = 0;
    const fwCache = createResilientAsyncCache(async () => {
      calls += 1;
      if (failNext) {
        throw new Error('network error loading FloatingWindowManager');
      }
      startedSync += 1;
      return { floatingWindowManager: { started: true } };
    });

    await assert.rejects(fwCache.get(), /network error/);
    assert.equal(calls, 1);
    assert.equal(startedSync, 0);

    failNext = false;
    const mod = await fwCache.get();
    assert.equal(calls, 2);
    assert.equal(startedSync, 1);
    assert.equal(mod.floatingWindowManager.started, true);

    // Subsequent call reuses resolved module without re-importing
    const mod2 = await fwCache.get();
    assert.equal(mod2, mod);
    assert.equal(calls, 2);
  });

  it('Finding 1c: main.ts catches all lazy-import callers, awaits workflow load before step actions, and avoids duplicate HDF5 error toasts', () => {
    const mainSrc = readUi('src/main.ts');

    assert.match(mainSrc, /bindPaletteLoaderToStore\(store,\s*ensurePaletteLoaded\)/);
    assert.match(mainSrc, /floatingWindowManagerCache\s*=\s*createResilientAsyncCache/);

    // launchWorkflowStep awaits Promise.all before executing step action
    const launchStepStart = mainSrc.indexOf('const launchWorkflowStep =');
    const launchStepEnd = mainSrc.indexOf('const workflowWorkbenchModal =', launchStepStart);
    assert.ok(launchStepStart > 0 && launchStepEnd > launchStepStart);
    const launchStepBody = mainSrc.slice(launchStepStart, launchStepEnd);
    const thenIdx = launchStepBody.indexOf('.then(');
    const execIdx = launchStepBody.indexOf('executeWorkflowStepAction(');
    assert.ok(thenIdx > 0 && execIdx > thenIdx, 'launchWorkflowStep must await workflow load before executeWorkflowStepAction');
    assert.match(launchStepBody, /\.catch\(/, 'launchWorkflowStep must catch Promise.all failures');

    // No uncaught lazy imports in activateWorkspace, activateToolkitPopout, launchWorkflowById, onOpenToolkit, ?workflow=
    assert.match(mainSrc, /ensureFitsWorkspaceLoaded\(\)[\s\S]{0,200}\.catch\(/);
    assert.match(mainSrc, /ensureStudioWorkspaceLoaded\(\)[\s\S]{0,200}\.catch\(/);
    assert.match(mainSrc, /activateToolkitPopout\s*=\s*\([\s\S]{0,1200}\.catch\(/);
    assert.match(mainSrc, /launchWorkflowById\s*=\s*\([\s\S]{0,800}\.catch\(/);
    assert.match(mainSrc, /onOpenToolkit:[\s\S]{0,500}\.catch\(/);
    assert.match(mainSrc, /if\s*\(hasDeepLinkedWorkflow\)[\s\S]{0,700}\.catch\(/);

    // openHdf5ModalPrefilled must not emit a duplicate 'Failed to load HDF5 modal' toast
    const dropStart = mainSrc.indexOf('const openHdf5ModalPrefilled =');
    const dropEnd = mainSrc.indexOf('const loadNativePath =', dropStart);
    assert.ok(dropStart > 0 && dropEnd > dropStart);
    const dropBody = mainSrc.slice(dropStart, dropEnd);
    assert.doesNotMatch(
      dropBody,
      /showToast\('Failed to load HDF5 modal'/,
      'openHdf5ModalPrefilled must not duplicate the HDF5 toast already emitted by store.subscribe',
    );
  });

  it('Finding 2a: SpectraPane.handleWindowMessage rejects untrusted origins/sources and accepts only the mounted viewport iframe', async () => {
    await withDom(
      ({ window, document }) => {
        const prevRay = { ...store.get().ray };
        const prevSid = store.getSelectedSightlineId();

        const iframe = document.createElement('iframe');
        iframe.className = 'local3d-iframe';
        iframe.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');
        const trustedWin = { name: 'trusted-viewport' } as unknown as typeof window;
        const evilWin = { name: 'evil-frame' } as unknown as typeof window;
        Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });
        document.body.appendChild(iframe);

        const pane = new SpectraPane({ deferInitialCast: true });
        document.body.appendChild(pane.el);

        try {
          store.updateRay({ impactB: 0.25, azimuthDeg: 45, inclinationDeg: 60, custom: true });

          // 1. Untrusted origin even with matching contentWindow must be rejected
          window.dispatchEvent(
            new window.MessageEvent('message', {
              origin: 'https://evil.example',
              source: trustedWin,
              data: {
                type: 'cgs-ray-selected',
                rayId: 'custom-ray',
                impactB: 0.88,
                azimuthDeg: 210,
                inclinationDeg: 15,
              },
            }),
          );
          assert.equal(store.get().ray.impactB, 0.25);
          assert.equal(store.get().ray.azimuthDeg, 45);

          // 2. Untrusted source even with trusted origin must be rejected
          window.dispatchEvent(
            new window.MessageEvent('message', {
              origin: 'http://localhost:5173',
              source: evilWin,
              data: {
                type: 'cgs-ray-selected',
                rayId: 'custom-ray',
                impactB: 0.77,
                azimuthDeg: 180,
                inclinationDeg: 20,
              },
            }),
          );
          assert.equal(store.get().ray.impactB, 0.25);

          // 3. Trusted origin + mounted iframe contentWindow updates ray cleanly
          window.dispatchEvent(
            new window.MessageEvent('message', {
              origin: 'http://localhost:5173',
              source: trustedWin,
              data: {
                type: 'cgs-ray-selected',
                rayId: 'custom-ray',
                impactB: 0.62,
                azimuthDeg: 135,
                inclinationDeg: 75,
              },
            }),
          );
          assert.equal(store.get().ray.impactB, 0.62);
          assert.equal(store.get().ray.azimuthDeg, 135);
          assert.equal(store.get().ray.inclinationDeg, 75);
        } finally {
          pane.destroy();
          iframe.remove();
          store.selectSightline(prevSid, prevRay);
        }
      },
      { url: 'http://localhost:5173/' },
    );
  });

  it('Finding 2b: Viewport3D requestExportCube/requestViewer reject cross-origin messages, liveRpc avoids wildcard "*", and index.html sets CSP + Referrer-Policy', async () => {
    await withDom(
      async ({ window, document }) => {
        const vp = new Viewport3D();
        document.body.appendChild(vp.el);
        const iframe = vp.el.querySelector('iframe') as HTMLIFrameElement;
        iframe.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');
        const posted: Array<{ payload: Record<string, unknown>; targetOrigin: string }> = [];
        const trustedWin = {
          postMessage: (payload: Record<string, unknown>, targetOrigin: string) => {
            posted.push({ payload, targetOrigin });
          },
        } as unknown as typeof window;
        Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });

        try {
          const exportPromise = vp.requestExportCube(1000);
          const reqMsg = posted.find((m) => m.payload.type === 'cgs:export-cube');
          assert.ok(reqMsg);
          assert.equal(reqMsg.targetOrigin, 'http://localhost:5173');
          const requestId = reqMsg.payload.requestId as string;

          // Cross-origin spoofed reply with matching source + requestId must be ignored
          window.dispatchEvent(
            new window.MessageEvent('message', {
              origin: 'https://evil.example',
              source: trustedWin,
              data: {
                type: 'cgs:export-cube-result',
                requestId,
                cube: { hacked: true },
              },
            }),
          );

          // Trusted reply resolves
          window.dispatchEvent(
            new window.MessageEvent('message', {
              origin: 'http://localhost:5173',
              source: trustedWin,
              data: {
                type: 'cgs:export-cube-result',
                requestId,
                cube: { ok: true },
              },
            }),
          );
          const cube = await exportPromise;
          assert.deepEqual(cube, { ok: true });
        } finally {
          vp.dispose();
        }
      },
      { url: 'http://localhost:5173/' },
    );

    const liveRpcSrc = readUi('src/api/liveRpc.ts');
    assert.ok(
      !/postMessage\([^)]*['"]\*['"]/.test(liveRpcSrc),
      'liveRpc.ts must never call postMessage with wildcard "*" targetOrigin',
    );
    assert.match(liveRpcSrc, /resolveViewportExpectedOrigin/);

    const indexHtml = readUi('index.html');
    assert.match(indexHtml, /<meta\s+name="referrer"\s+content="same-origin"/i);
    assert.match(indexHtml, /<meta[^>]+http-equiv="Content-Security-Policy"/i);
    assert.match(indexHtml, /object-src\s+'none'/);
    assert.match(indexHtml, /base-uri\s+'self'/);
    assert.match(indexHtml, /form-action\s+'none'/);
    assert.doesNotMatch(indexHtml, /frame-ancestors/i);
  });

  it('Finding 3: hidden 3D workspace pauses status-bar telemetry & rendering, bootstrap returns cleanup, and dead wiring is removed', async () => {
    await withDom(
      ({ document }) => {
        const vp = new Viewport3D();
        document.body.appendChild(vp.el);
        const iframe = vp.el.querySelector('iframe') as HTMLIFrameElement;
        iframe.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');
        const posted: Array<Record<string, unknown>> = [];
        Object.defineProperty(iframe, 'contentWindow', {
          value: {
            postMessage: (payload: Record<string, unknown>) => posted.push(payload),
          },
          configurable: true,
        });

        try {
          vp.setTelemetrySubscribed(true, 'status-bar');
          vp.setPaneVisible(false);
          vp.setTelemetrySubscribed(false, 'status-bar');

          assert.ok(
            posted.some((m) => m.type === 'cgs:set-render-paused' && m.paused === true),
            'setPaneVisible(false) must post cgs:set-render-paused paused=true',
          );
          assert.ok(
            posted.some((m) => m.type === 'cgs:telemetry-subscribe' && m.enabled === false),
            'unsubscribing status-bar telemetry must post cgs:telemetry-subscribe enabled=false',
          );

          vp.setPaneVisible(true);
          vp.setTelemetrySubscribed(true, 'status-bar');
          assert.ok(
            posted.some((m) => m.type === 'cgs:set-render-paused' && m.paused === false),
            'setPaneVisible(true) must resume rendering with paused=false',
          );
        } finally {
          vp.dispose();
        }
      },
      { url: 'http://localhost:5173/' },
    );

    const mainSrc = readUi('src/main.ts');
    assert.match(mainSrc, /syncViewportActiveState/);
    assert.match(mainSrc, /viewport\.setTelemetrySubscribed\(is3dVisible,\s*'status-bar'\)/);
    assert.match(mainSrc, /viewport\.setPaneVisible\(is3dVisible\)/);
    assert.match(mainSrc, /function bootstrap\(\):\s*\(\)\s*=>\s*void/);
    assert.match(mainSrc, /disposers\.push\(\(\) => ro\.disconnect\(\)\)/);
    assert.match(mainSrc, /disposers\.push\(\(\) => unifiedTooltip\.dispose\(\)\)/);
    assert.match(mainSrc, /listenWindow\('pagehide',\s*cleanup/);
    assert.doesNotMatch(
      mainSrc,
      /statusRightGroup\.querySelector\('\[data-slot="engine-label"\]'\)/,
      'Dead engine-label lookup inside statusRightGroup must be removed',
    );

    const scaleRailSrc = readUi('src/components/ScaleRail.ts');
    assert.doesNotMatch(scaleRailSrc, /'\blabs\b'/);

    const viteConfig = readUi('vite.config.ts');
    const chunkModuleMatches = [...viteConfig.matchAll(/id\.includes\(['"]([^'"]+)['"]\)/g)];
    assert.ok(chunkModuleMatches.length > 0, 'Expected manualChunks rules in vite.config.ts');
    for (const m of chunkModuleMatches) {
      const relPath = m[1];
      assert.ok(
        existsSync(resolve(process.cwd(), relPath)),
        `vite.config.ts manualChunks references non-existent module: ${relPath}`,
      );
    }
  });
});
