import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import { normalizeCloudyModelId } from '../../components/analysis/analysisTypes';
import { normalizeCloudyModelId as reExportedNormalizeCloudyModelId } from '../../components/analysis/analysisIonRatioDiagnostic';
import { SplitPane } from '../../components/SplitPane';
// @ts-expect-error JS portal module without TypeScript declaration file
import { extractCameraFrame } from '../../../../portals/shared/js/astroSplatStageController.js';

const uiRoot = process.cwd();
const repoRoot = resolve(uiRoot, '..');

function readRepo(...parts: string[]): string {
  return readFileSync(resolve(repoRoot, ...parts), 'utf8');
}

describe('Wave 159: Bundle chunk isolation & render pacing', () => {
  it('keeps macroReplay, hostedVizCube, and analysisExport off heavy lazy chunks', () => {
    const macroReplaySrc = readRepo('ui', 'src', 'lib', 'macroReplay.ts');
    assert.ok(
      !/from\s+['"]\.\.\/components\/analysis\/analysisIonRatioDiagnostic['"]/.test(macroReplaySrc),
      'macroReplay.ts must not statically import analysisIonRatioDiagnostic (pulls 46 kB of AnalysisView helpers into entry)',
    );
    assert.match(
      macroReplaySrc,
      /from\s+['"]\.\.\/components\/analysis\/analysisTypes['"]/,
      'macroReplay.ts must import normalizeCloudyModelId from lightweight analysisTypes',
    );

    const hostedVizSrc = readRepo('ui', 'src', 'lib', 'hostedVizCube.ts');
    assert.ok(
      !/from\s+['"]\.\.\/api\/client['"]/.test(hostedVizSrc),
      'hostedVizCube.ts must import core helpers from ../api/coreClient rather than ../api/client',
    );

    const analysisExportSrc = readRepo('ui', 'src', 'components', 'analysis', 'analysisExport.ts');
    assert.ok(
      !/from\s+['"]\.\.\/\.\.\/api\/client['"]/.test(analysisExportSrc),
      'analysisExport.ts must import core helpers from ../../api/coreClient rather than ../../api/client',
    );

    // Functional parity for normalizeCloudyModelId & re-export
    assert.equal(normalizeCloudyModelId('c23-fg20'), 'c23-fg20');
    assert.equal(normalizeCloudyModelId('c23.01'), 'c23-fg20');
    assert.equal(normalizeCloudyModelId('FG20'), 'c23-fg20');
    assert.equal(normalizeCloudyModelId('c17-fg11'), 'c17-fg11');
    assert.equal(normalizeCloudyModelId(null), 'c17-fg11');
    assert.equal(reExportedNormalizeCloudyModelId, normalizeCloudyModelId);
  });

  it('vite.config.ts isolates api-core, shell-meta, and spectra-pane so lazy chunks are not hoisted into initial load', () => {
    const viteCfg = readRepo('ui', 'vite.config.ts');
    assert.match(viteCfg, /return\s+['"]api-core['"]/);
    assert.match(viteCfg, /return\s+['"]shell-meta['"]/);
    assert.match(viteCfg, /return\s+['"]spectra-pane['"]/);
    assert.match(viteCfg, /src\/lib\/toolkitIds\.ts/);
    assert.match(viteCfg, /src\/data\/defaultShortcuts\.ts/);
    assert.match(viteCfg, /src\/state\/shortcutsStore\.ts/);
    assert.match(viteCfg, /src\/api\/coreClient\.ts/);
  });

  it('SplitPane caches drag geometry on pointerdown and rAF-coalesces pointermove resize callbacks', () => {
    const win = new Window({ url: 'http://localhost/' });
    const prevGlobals = {
      window: globalThis.window,
      document: globalThis.document,
      localStorage: globalThis.localStorage,
      requestAnimationFrame: globalThis.requestAnimationFrame,
      cancelAnimationFrame: globalThis.cancelAnimationFrame,
      PointerEvent: globalThis.PointerEvent,
    };

    const rafQueue = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;
    const mockRaf = (cb: FrameRequestCallback): number => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    };
    const mockCancelRaf = (id: number): void => {
      rafQueue.delete(id);
    };

    Object.assign(globalThis, {
      window: win as unknown as Window & typeof globalThis,
      document: win.document,
      localStorage: win.localStorage,
      requestAnimationFrame: mockRaf,
      cancelAnimationFrame: mockCancelRaf,
    });
    (win as unknown as { requestAnimationFrame: typeof mockRaf }).requestAnimationFrame = mockRaf;
    (win as unknown as { cancelAnimationFrame: typeof mockCancelRaf }).cancelAnimationFrame = mockCancelRaf;

    let split: SplitPane | null = null;
    try {
      const left = win.document.createElement('div') as unknown as HTMLElement;
      const right = win.document.createElement('div') as unknown as HTMLElement;
      let resizeCalls = 0;
      split = new SplitPane(left, right, () => {
        resizeCalls += 1;
      });
      globalThis.document.body.appendChild(split.el);

      // Drain initial sync rAF
      for (const [id, cb] of [...rafQueue.entries()]) {
        rafQueue.delete(id);
        cb(16);
      }
      resizeCalls = 0;

      let rectCalls = 0;
      (split.el as unknown as { getBoundingClientRect: () => DOMRect }).getBoundingClientRect = () => {
        rectCalls += 1;
        return {
          left: 0,
          top: 0,
          right: 1000,
          bottom: 600,
          width: 1000,
          height: 600,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        } as DOMRect;
      };

      const divider = split.el.querySelector('.split-divider') as unknown as HTMLElement;
      assert.ok(divider, 'expected split divider element');

      divider.dispatchEvent(new win.Event('pointerdown', { bubbles: true, cancelable: true }) as unknown as Event);
      assert.equal(rectCalls, 1, 'pointerdown should measure container rect once');

      // Fire 5 high-frequency pointermove events in the same frame
      for (const clientX of [300, 350, 400, 450, 500]) {
        const moveEv = new win.Event('pointermove', { bubbles: true });
        Object.defineProperty(moveEv, 'clientX', { value: clientX });
        Object.defineProperty(moveEv, 'clientY', { value: 100 });
        win.dispatchEvent(moveEv);
      }

      assert.equal(rectCalls, 1, 'pointermove burst must not trigger extra getBoundingClientRect() reflows');
      assert.equal(resizeCalls, 0, 'pointermove burst must coalesce onResize into rAF');
      assert.ok(Math.abs(split.getRatio() - 0.5) < 1e-6, 'ratio updates immediately from cached drag rect');

      // Flush 1 animation frame -> exactly 1 resize callback for all 5 pointermoves
      const pending = [...rafQueue.entries()];
      assert.equal(pending.length, 1, 'expected exactly one scheduled rAF for pointermove burst');
      rafQueue.clear();
      pending[0][1](32);
      assert.equal(resizeCalls, 1, 'single rAF tick should invoke onResize once');

      win.dispatchEvent(new win.Event('pointerup'));
      assert.equal(resizeCalls, 2, 'pointerup commits final settled resize callback');
    } finally {
      split?.destroy();
      Object.assign(globalThis, prevGlobals);
      void win.close();
    }
  });

  it('extractCameraFrame reuses caller scratch buffers in-place without per-frame Float32Array allocations', () => {
    const viewArr = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1];
    const projArr = [2.4, 0, 0, 0, 0, 1.8, 0, 0, 0, 0, -1, -1, 0, 0, -0.2, 0];
    const camera = {
      matrixWorldInverse: { elements: viewArr },
      projectionMatrix: { elements: projArr },
    };

    const scratchView = new Float32Array(16);
    const scratchProj = new Float32Array(16);
    const scratchViewport: [number, number] = [0, 0];
    const scratchFocal: [number, number] = [0, 0];
    const scratch = {
      viewMatrix: scratchView,
      projMatrix: scratchProj,
      viewport: scratchViewport,
      focal: scratchFocal,
    };

    const frame = extractCameraFrame(camera, 1000, 500, scratch);
    assert.equal(frame, scratch, 'should return the provided scratch container in-place');
    assert.equal(frame?.viewMatrix, scratchView, 'should reuse viewMatrix Float32Array');
    assert.equal(frame?.projMatrix, scratchProj, 'should reuse projMatrix Float32Array');
    assert.equal(frame?.viewport, scratchViewport, 'should reuse viewport tuple');
    assert.equal(frame?.focal, scratchFocal, 'should reuse focal tuple');
    assert.equal(frame?.viewMatrix[14], -5);
    assert.ok(Math.abs((frame?.projMatrix[0] ?? 0) - 2.4) < 1e-6);
    assert.deepEqual(frame?.viewport, [1000, 500]);
    assert.ok(Math.abs((frame?.focal[0] ?? 0) - 1200) < 1e-3);
    assert.ok(Math.abs((frame?.focal[1] ?? 0) - 450) < 1e-3);

    // Backwards-compatible allocating path when scratch is omitted
    const standalone = extractCameraFrame(camera, 800, 600);
    assert.ok(standalone && standalone !== scratch);
    assert.deepEqual(standalone.viewport, [800, 600]);
  });

  it('portals/unified3d/index.html rAF-coalesces window resize and compare swipe pointermove', () => {
    const portalHtml = readRepo('portals', 'unified3d', 'index.html');
    assert.match(
      portalHtml,
      /let\s+unifiedResizeRaf\s*=\s*0;[\s\S]*?function\s+applyUnifiedResize\(\)[\s\S]*?window\.addEventListener\("resize",\s*\(\)\s*=>\s*\{\s*if\s*\(!unifiedResizeRaf\)\s*\{\s*unifiedResizeRaf\s*=\s*requestAnimationFrame\(applyUnifiedResize\);/,
      'unified3d window resize handler must be rAF-coalesced',
    );
    assert.match(
      portalHtml,
      /let\s+swipeTrackRect\s*=\s*null;[\s\S]*?let\s+cmpSwipeRaf\s*=\s*0;[\s\S]*?requestAnimationFrame\(flushCompareSwipeRender\)/,
      'unified3d compare swipe handle must cache track rect and rAF-coalesce overlay renders',
    );
  });
});
