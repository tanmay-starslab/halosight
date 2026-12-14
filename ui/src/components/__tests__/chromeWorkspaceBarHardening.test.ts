import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { FitsWorkspace } from '../FitsWorkspace';
import { Observatory2DInspector, type Map2DDescriptor } from '../Observatory2DInspector';
import { SplitPane } from '../SplitPane';
import { TngApiTab } from '../TngApiTab';
import { resolveEffectiveWorkspaceTab, WorkspaceBar } from '../WorkspaceBar';
import { Hdf5Modal } from '../Hdf5Modal';
import { StudioWorkspace } from '../StudioWorkspace';
import { withDom } from '../../test/domHarness';
import { WORKSPACES } from '../../state/workspaceRouter';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

function makeTestMap(size = 16): Map2DDescriptor {
  const values = new Float32Array(size * size);
  for (let i = 0; i < values.length; i++) {
    values[i] = 1 + (i % size) * 0.25;
  }
  return {
    values,
    width: size,
    height: size,
    label: 'Test 2D Map',
    unit: 'cm^-2',
    halfExtentKpc: 25,
    redshift: 0.05,
    yUp: true,
  };
}

describe('W53 Chrome & Workspace Bar UI Hardening', () => {
  it('Finding 1: Observatory2DInspector.importDs9Text imports valid DS9 .reg and rejects invalid/empty input', () => {
    const map = makeTestMap();
    const notifications: Array<[string, string | undefined]> = [];
    let redraws = 0;
    let closeCalls = 0;

    const inspector = Object.create(Observatory2DInspector.prototype) as Observatory2DInspector;
    const internals = inspector as unknown as Record<string, unknown>;
    internals.opts = {
      scopeId: 'test-ds9',
      getActiveMap: () => map,
      onRedraw: () => {
        redraws += 1;
      },
      onNotify: (msg: string, sub?: string) => {
        notifications.push([msg, sub]);
      },
      enablePvSlit: false,
    };
    internals.ds9Textarea = { value: '', blur: () => {}, focus: () => {} };
    internals.ds9StatusEl = { textContent: '' };
    internals.ds9FrameSelectEl = { value: 'image' };
    internals.ds9CoordFrame = 'image';
    internals.ds9OverlayEl = { classList: { contains: () => false, remove: () => {} } };
    internals.regions = [];
    internals.activeRegionIdx = -1;
    internals.lastStats = null;
    internals.lastPhotometry = null;
    internals.statsMetaEl = { textContent: '' };
    internals.statsReqSeq = 0;
    internals.statsAbort = null;
    internals.renderStatsPanel = () => {};
    internals.fetchRegionStats = async () => {};
    internals.fetchPvSlice = async () => {};
    internals.closeDs9Dialog = () => {
      closeCalls += 1;
    };

    // Empty / invalid .reg must return false and not notify
    assert.equal(inspector.importDs9Text('   \n  ', { notify: false }), false);
    assert.equal(inspector.importDs9Text('# comment only\nnot a region', { notify: false }), false);
    assert.equal(inspector.getRegions().length, 0);
    assert.equal(redraws, 0);

    // Valid DS9 image circle region must import and return true
    const validReg = '# Region file format: DS9 version 4.1\nimage\ncircle(8.5,8.5,3.0)\n';
    assert.equal(inspector.importDs9Text(validReg, { notify: false }), true);
    assert.equal(inspector.getRegions().length, 1);
    assert.equal(inspector.getRegions()[0].kind, 'circle');
    assert.equal(redraws, 1);
    assert.equal(closeCalls, 1);
    assert.equal(notifications.length, 0);
  });

  it('Finding 1: FitsWorkspace.loadDs9RegionsFile delegates to importDs9Text and only notifies success on valid import', async () => {
    const notifications: Array<[string, string | undefined]> = [];
    const importCalls: Array<[string, { notify?: boolean } | undefined]> = [];
    let importResult = true;

    const ws = Object.create(FitsWorkspace.prototype) as FitsWorkspace;
    const internals = ws as unknown as Record<string, unknown>;
    internals.opts = {
      onNotify: (msg: string, sub?: string) => {
        notifications.push([msg, sub]);
      },
    };
    internals.inspector = {
      importDs9Text: (raw: string, opts?: { notify?: boolean }) => {
        importCalls.push([raw, opts]);
        return importResult;
      },
    };

    const makeMockFile = (name: string, content: string) =>
      ({
        name,
        size: content.length,
        text: async () => content,
      }) as unknown as File;

    // Valid import
    importResult = true;
    const ok = await ws.loadDs9RegionsFile(makeMockFile('good.reg', 'image\ncircle(5,5,2)\n'));
    assert.equal(ok, true);
    assert.equal(importCalls.length, 1);
    assert.deepEqual(importCalls[0][1], { notify: false });
    assert.equal(notifications[0][0], 'Imported DS9 Regions');

    // Invalid import must return false and emit failure notification
    importResult = false;
    const bad = await ws.loadDs9RegionsFile(makeMockFile('empty.reg', '# empty'));
    assert.equal(bad, false);
    assert.equal(notifications[1][0], 'No valid DS9 regions found');
  });

  it('Finding 2: DS9 dialog has aria-modal="true", handles Escape from textarea/select, and manages focus', async () => {
    await withDom(async ({ document, window }) => {
      const insp = new Observatory2DInspector({
        scopeId: 'ds9a11y',
        isHostOpen: () => true,
        getActiveMap: () => makeTestMap(),
        onRedraw: () => {},
      });
      document.body.append(insp.toolbarEl, insp.ds9OverlayEl);
      try {
        const dialog = document.querySelector('.obs2d-ds9-dialog');
        assert.ok(dialog, 'DS9 dialog is in the DOM');
        assert.equal(dialog!.getAttribute('role'), 'dialog');
        assert.equal(dialog!.getAttribute('aria-modal'), 'true');
        const overlay = insp.ds9OverlayEl;
        // Escape typed inside the textarea still closes the open dialog (before the INPUT/TEXTAREA early return).
        await (insp as unknown as { openDs9Dialog: () => Promise<void> }).openDs9Dialog();
        assert.equal(overlay.classList.contains('open'), true);
        const ta = dialog!.querySelector('textarea')!;
        ta.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event);
        assert.equal(overlay.classList.contains('open'), false, 'Escape from the textarea closes the dialog');
      } finally {
        insp.destroy();
      }
    });

    // Behavioral focus move on openDs9Dialog and focus restore on closeDs9Dialog
    let textareaFocused = 0;
    let textareaBlurred = 0;
    let triggerFocused = 0;
    let isOpen = false;

    const triggerBtn = {
      isConnected: true,
      focus: () => {
        triggerFocused += 1;
      },
    };
    const inspector = Object.create(Observatory2DInspector.prototype) as Observatory2DInspector;
    const internals = inspector as unknown as Record<string, unknown>;
    internals.ds9OverlayEl = {
      classList: {
        add: () => {
          isOpen = true;
        },
        remove: () => {
          isOpen = false;
        },
        contains: () => isOpen,
      },
    };
    internals.ds9FrameSelectEl = { value: 'image' };
    internals.ds9CoordFrame = 'image';
    internals.ds9ReturnFocusEl = null;
    internals.ds9Textarea = {
      value: '',
      focus: () => {
        textareaFocused += 1;
      },
      blur: () => {
        textareaBlurred += 1;
      },
    };
    internals.toolbarEl = {
      querySelector: () => triggerBtn,
    };
    internals.refreshDs9ExportText = () => {};

    await (internals.openDs9Dialog as () => Promise<void>).call(inspector);
    assert.equal(isOpen, true);
    assert.equal(textareaFocused, 1, 'openDs9Dialog should move focus into textarea');

    (internals.closeDs9Dialog as () => void).call(inspector);
    assert.equal(isOpen, false);
    assert.equal(textareaBlurred, 1);
    assert.equal(triggerFocused, 1, 'closeDs9Dialog should restore focus to DS9 trigger button');
  });

  it('Finding 3: TngApiTab.destroy() removes document listeners, unsubscribes key listener, and stops archive polling', () => {
    const removed: Array<[string, unknown]> = [];
    const origDoc = globalThis.document;
    globalThis.document = {
      removeEventListener: (type: string, fn: unknown) => {
        removed.push([type, fn]);
      },
    } as unknown as Document;

    try {
      let stoppedPolling = 0;
      let unsubbedKey = 0;
      const onClick = () => {};
      const onKeyDown = () => {};

      const tab = Object.create(TngApiTab.prototype) as TngApiTab;
      const internals = tab as unknown as Record<string, unknown>;
      internals.onDocClickBound = onClick;
      internals.onDocKeyDownBound = onKeyDown;
      internals.unsubApiKey = () => {
        unsubbedKey += 1;
      };
      internals.stopArchivePolling = () => {
        stoppedPolling += 1;
      };

      tab.destroy();
      assert.equal(stoppedPolling, 1);
      assert.equal(unsubbedKey, 1);
      assert.deepEqual(removed, [
        ['click', onClick],
        ['keydown', onKeyDown],
      ]);

      // Idempotent second destroy should not remove again
      tab.destroy();
      assert.equal(removed.length, 2);
      assert.equal(unsubbedKey, 1);
    } finally {
      globalThis.document = origDoc;
    }

  });

  it('Finding 3b: Hdf5Modal.destroy() destroys its TngApiTab', async () => {
    await withDom(() => {
      const modal = new Hdf5Modal();
      const tab = (modal as unknown as { tngTab: { destroy: () => void } }).tngTab;
      let destroyed = 0;
      const orig = tab.destroy.bind(tab);
      tab.destroy = () => {
        destroyed += 1;
        orig();
      };
      modal.destroy();
      assert.equal(destroyed, 1);
    });
  });

  it('Finding 4: TngApiTab active filter chips use keyboard-accessible <button> with aria-label', async () => {
    await withDom(({ document }) => {
      const tab = new TngApiTab({ onOpenCutout: async () => {} });
      document.body.appendChild(tab.el);
      try {
        const t = tab as unknown as { activeFilters: Array<{ field: string; min?: number }>; renderActiveFilterChips: () => void };
        t.activeFilters = [{ field: 'mass_stars', min: 9 }];
        t.renderActiveFilterChips();
        const edit = tab.el.querySelector<HTMLButtonElement>('.tng-filter-chip-text');
        assert.ok(edit, 'chip text is rendered');
        assert.equal(edit!.tagName, 'BUTTON');
        assert.equal(edit!.type, 'button');
        assert.match(edit!.getAttribute('aria-label') ?? '', /^Edit .+ filter$/);
        const rm = tab.el.querySelector<HTMLButtonElement>('.tng-filter-chip-rm');
        assert.equal(rm?.tagName, 'BUTTON');
        assert.equal(rm?.getAttribute('aria-label'), 'Remove mass_stars filter');
      } finally {
        tab.destroy();
      }
    });
  });

  // Source-level on purpose: happy-dom does not resolve the cascade for pseudo-classes or appearance; real behaviour covered by the Playwright smoke and sweep jobs.
  it('Finding 4b: filter chip text button keeps its reset and focus-visible styles', () => {
    const css = uiSrc('styles/hdf5-modal.css');
    assert.match(css, /\.tng-filter-chip-text\s*\{[^}]*appearance:\s*none;/s);
    assert.match(css, /\.tng-filter-chip-text:focus-visible\s*\{/);
  });

  it('Finding 5: FitsWorkspace.redrawCanvas() caches rasterized offscreen canvas across overlay-only redraws', () => {
    let offscreenAllocs = 0;
    let drawImageCalls = 0;
    const origDoc = globalThis.document;
    const origWin = globalThis.window;

    const makeMockCtx = () => ({
      save: () => {},
      restore: () => {},
      scale: () => {},
      setTransform: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      drawImage: () => {
        drawImageCalls += 1;
      },
      createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
      putImageData: () => {},
      imageSmoothingEnabled: true,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    });

    globalThis.window = { devicePixelRatio: 1 } as unknown as Window & typeof globalThis;
    globalThis.document = {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          offscreenAllocs += 1;
          const octx = makeMockCtx();
          return {
            width: 0,
            height: 0,
            getContext: () => octx,
          };
        }
        return {};
      },
    } as unknown as Document;

    try {
      let stretchKey = 'zscale|1.00|0.50';
      const mainCtx = makeMockCtx();
      const ws = Object.create(FitsWorkspace.prototype) as FitsWorkspace;
      const internals = ws as unknown as Record<string, unknown>;
      internals.currentMap = makeTestMap(8);
      internals.rasterCache = null;
      internals.canvasEl = {
        width: 0,
        height: 0,
        getBoundingClientRect: () => ({ width: 320, height: 240 }),
        getContext: () => mainCtx,
      };
      internals.inspector = {
        getStretch: () => 'zscale',
        getContrast: () => 1.0,
        getBias: () => 0.5,
        getStretchCacheKey: () => stretchKey,
        drawMapOverlays: () => {},
      };
      internals.drawSightlineOverlay = () => {};
      internals.drawMapExtras = () => {};

      // First draw allocates offscreen canvas once
      ws.redrawCanvas();
      assert.equal(offscreenAllocs, 1);
      assert.equal(drawImageCalls, 1);

      // Second overlay-only redraw reuses cached offscreen canvas
      ws.redrawCanvas();
      assert.equal(offscreenAllocs, 1, 'overlay-only redraw must reuse cached offscreen canvas');
      assert.equal(drawImageCalls, 2);

      // Stretch change invalidates cache and re-rasterizes
      stretchKey = 'asinh|1.20|0.50';
      ws.redrawCanvas();
      assert.equal(offscreenAllocs, 2, 'stretch key change must re-rasterize');
      assert.equal(drawImageCalls, 3);
    } finally {
      globalThis.document = origDoc;
      globalThis.window = origWin;
    }
  });

  it('Finding 6: Observatory2DInspector.drawMapOverlays() reuses cached lastPhotometry without recomputing', () => {
    const map = makeTestMap(16);
    let computeCalls = 0;
    let overlayDrawCalls = 0;
    const cachedPhot = {
      apertureFlux: 42,
      netFlux: 40,
      skyMedian: 0.5,
      skyMadSigma: 0.1,
      snr: 15,
      nAperturePixels: 28,
      nSkyPixels: 64,
      skyInnerRadiusPx: 5,
      skyOuterRadiusPx: 8,
    };

    const inspector = Object.create(Observatory2DInspector.prototype) as Observatory2DInspector;
    const internals = inspector as unknown as Record<string, unknown>;
    internals.showWcsGrid = false;
    internals.showContours = false;
    internals.contourLevels = [];
    internals.frozen = false;
    internals.frozenPix = null;
    internals.regions = [{ kind: 'circle', cx: 8, cy: 8, r: 3 }];
    internals.activeRegionIdx = 0;
    internals.draftRegion = null;
    internals.lastPhotometry = cachedPhot;
    internals.strokeRegion = () => {};
    internals.computeActivePhotometry = () => {
      computeCalls += 1;
      return cachedPhot;
    };
    internals.drawAperturePhotometryOverlay = () => {
      overlayDrawCalls += 1;
    };

    const mockCtx = {
      save: () => {},
      restore: () => {},
      beginPath: () => {},
      rect: () => {},
      clip: () => {},
    } as unknown as CanvasRenderingContext2D;

    // With cached lastPhotometry, computeActivePhotometry must not be called
    inspector.drawMapOverlays(mockCtx, { x: 0, y: 0, w: 160, h: 160 }, map);
    assert.equal(computeCalls, 0);
    assert.equal(overlayDrawCalls, 1);

    // When lastPhotometry is null, it falls back to computeActivePhotometry
    internals.lastPhotometry = null;
    inspector.drawMapOverlays(mockCtx, { x: 0, y: 0, w: 160, h: 160 }, map);
    assert.equal(computeCalls, 1);
    assert.equal(overlayDrawCalls, 2);
  });

  it('Finding 7: WorkspaceBar tabs link via id/aria-controls to role="tabpanel" panels across all workspaces', async () => {
    await withDom(({ document }) => {
      const bar = new WorkspaceBar({ onSelectWorkspace() {}, onPopOutWorkspace() {} });
      const left = document.createElement('div');
      const right = document.createElement('div');
      const split = new SplitPane(left, right);
      const fits = new FitsWorkspace();
      const studio = new StudioWorkspace({ actions: {} as never });
      document.body.append(bar.el, split.el, fits.el, studio.el);
      try {
        for (const ws of WORKSPACES) {
          const tab = bar.el.querySelector<HTMLElement>(`#cgs-ws-tab-${ws.id}`);
          assert.ok(tab, `tab for ${ws.id}`);
          assert.equal(tab!.getAttribute('role'), 'tab');
          assert.equal(tab!.getAttribute('aria-controls'), `cgs-ws-panel-${ws.id}`);
          const panel = document.getElementById(`cgs-ws-panel-${ws.id}`);
          assert.ok(panel, `Missing tabpanel id cgs-ws-panel-${ws.id}`);
          assert.equal(panel!.getAttribute('role'), 'tabpanel', ws.id);
          assert.equal(panel!.getAttribute('aria-labelledby'), `cgs-ws-tab-${ws.id}`, ws.id);
        }
      } finally {
        split.destroy();
        fits.destroy();
        studio.destroy();
        bar.destroy();
      }
    });
  });

  it('Codex P2: workspace tab selection stays predictable and SplitPane tabpanel semantics stay synchronized across layout transitions', () => {
    // resolveEffectiveWorkspaceTab never silently hijacks the active workspace tab based on layoutMode
    assert.equal(resolveEffectiveWorkspaceTab('cgm', 'split'), 'cgm');
    assert.equal(resolveEffectiveWorkspaceTab('cgm', '3d'), 'cgm');
    assert.equal(resolveEffectiveWorkspaceTab('cgm', 'spectra'), 'cgm');
    assert.equal(resolveEffectiveWorkspaceTab('spectra', 'spectra'), 'spectra');
    assert.equal(resolveEffectiveWorkspaceTab('spectra', 'split'), 'spectra');
    assert.equal(resolveEffectiveWorkspaceTab('spectra', '3d'), 'spectra');
    assert.equal(resolveEffectiveWorkspaceTab('fits', 'spectra'), 'fits');
    assert.equal(resolveEffectiveWorkspaceTab('studio', 'spectra'), 'studio');

    // SplitPane.applySizes updates role/aria-labelledby/aria-hidden across split, 3d, and spectra modes
    const makeMockEl = () => {
      const attrs = new Map<string, string>();
      const classes = new Set<string>();
      return {
        attrs,
        classes,
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        classList: {
          add: (c: string) => classes.add(c),
          remove: (c: string) => classes.delete(c),
          contains: (c: string) => classes.has(c),
        },
        setAttribute: (k: string, v: string) => attrs.set(k, v),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => attrs.delete(k),
      };
    };

    const el = makeMockEl();
    const leftPane = makeMockEl();
    const rightPane = makeMockEl();
    const divider = makeMockEl();
    const pane = Object.create(SplitPane.prototype) as SplitPane;
    const internals = pane as unknown as Record<string, unknown>;
    internals.el = el;
    internals.leftPane = leftPane;
    internals.rightPane = rightPane;
    internals.divider = divider;
    internals.ratio = 0.42;

    const applySizes = internals.applySizes as (mode: 'split' | '3d' | 'spectra', swapped: boolean) => void;

    // Split mode: leftPane is active CGM tabpanel; rightPane is companion region (not an unselected visible tabpanel)
    applySizes.call(pane, 'split', false);
    assert.equal(leftPane.getAttribute('role'), 'tabpanel');
    assert.equal(leftPane.getAttribute('aria-labelledby'), 'cgs-ws-tab-cgm');
    assert.equal(leftPane.getAttribute('aria-hidden'), null);
    assert.equal(rightPane.getAttribute('role'), 'region');
    assert.equal(rightPane.getAttribute('aria-labelledby'), null);
    assert.equal(rightPane.getAttribute('aria-label'), 'Spectra Pane');
    assert.equal(rightPane.getAttribute('aria-hidden'), null);

    // Spectra-only mode: rightPane is active Spectra tabpanel; leftPane is hidden
    applySizes.call(pane, 'spectra', false);
    assert.equal(leftPane.classes.has('hidden'), true);
    assert.equal(leftPane.getAttribute('aria-hidden'), 'true');
    assert.equal(rightPane.classes.has('hidden'), false);
    assert.equal(rightPane.getAttribute('role'), 'tabpanel');
    assert.equal(rightPane.getAttribute('aria-labelledby'), 'cgs-ws-tab-spectra');
    assert.equal(rightPane.getAttribute('aria-hidden'), null);

    // 3D-only mode: leftPane is active CGM tabpanel; rightPane is hidden
    applySizes.call(pane, '3d', false);
    assert.equal(leftPane.classes.has('hidden'), false);
    assert.equal(leftPane.getAttribute('role'), 'tabpanel');
    assert.equal(leftPane.getAttribute('aria-labelledby'), 'cgs-ws-tab-cgm');
    assert.equal(leftPane.getAttribute('aria-hidden'), null);
    assert.equal(rightPane.classes.has('hidden'), true);
    assert.equal(rightPane.getAttribute('aria-hidden'), 'true');
  });
});
