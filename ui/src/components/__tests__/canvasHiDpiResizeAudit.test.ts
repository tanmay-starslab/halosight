import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { AnalysisView } from '../AnalysisView';
import { FitsWorkspace } from '../FitsWorkspace';
import { LenstronomyToolkitModal } from '../LenstronomyToolkitModal';
import { MesaToolkitModal } from '../MesaToolkitModal';
import { Observatory2DInspector } from '../Observatory2DInspector';
import { ProspectorToolkitModal } from '../ProspectorToolkitModal';
import { SpectraPane } from '../SpectraPane';

const UI_SRC = resolve(process.cwd(), 'src');

function readComponent(fileName: string): string {
  return readFileSync(resolve(UI_SRC, 'components', fileName), 'utf8');
}

describe('Canvas HiDPI, DPR Scaling & Resize Lifecycle Audit Regressions', () => {
  it('MesaToolkitModal.getCanvasContext returns null when hidden (0x0) without O(4^n) backing-store growth', () => {
    const g = globalThis as Record<string, unknown>;
    const origWindow = g.window;
    g.window = { devicePixelRatio: 2 };
    try {
      let width = 640;
      let height = 320;
      let writes = 0;
      const fakeCanvas = {
        get width() {
          return width;
        },
        set width(v: number) {
          writes += 1;
          width = v;
        },
        get height() {
          return height;
        },
        set height(v: number) {
          writes += 1;
          height = v;
        },
        getBoundingClientRect: () => ({ width: 0, height: 0 }),
        getContext: () => ({
          setTransform: () => {},
          fillRect: () => {},
        }),
      } as unknown as HTMLCanvasElement;

      const modal = Object.create(MesaToolkitModal.prototype) as {
        getCanvasContext: (c: HTMLCanvasElement | null) => unknown;
      };
      for (let i = 0; i < 8; i++) {
        assert.equal(modal.getCanvasContext(fakeCanvas), null);
      }
      assert.equal(width, 640);
      assert.equal(height, 320);
      assert.equal(writes, 0);
    } finally {
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
    }
  });

  it('FitsWorkspace.redrawCanvas uses ctx.setTransform(dpr, ...) and guards createImageData dimensions', () => {
    const src = readComponent('FitsWorkspace.ts');
    assert.match(src, /ctx\.setTransform\(dpr,\s*0,\s*0,\s*dpr,\s*0,\s*0\)/);
    assert.doesNotMatch(src, /ctx\.scale\(dpr,\s*dpr\)/);
    assert.match(src, /if\s*\(!isValidImageDataDimensions\(width,\s*height\)\)\s*return;/);
  });

  it('LenstronomyToolkitModal uses ctx.setTransform and guards drawRasterField against n <= 0 / NaN', () => {
    const src = readComponent('LenstronomyToolkitModal.ts');
    assert.match(src, /ctx\.setTransform\(dpr,\s*0,\s*0,\s*dpr,\s*0,\s*0\)/);
    assert.doesNotMatch(src, /ctx\.scale\(dpr,\s*dpr\)/);
    assert.match(src, /if\s*\(!isValidImageDataDimensions\(n,\s*n\)\)\s*return;/);

    const modal = Object.create(LenstronomyToolkitModal.prototype) as {
      drawRasterField: (
        ctx: CanvasRenderingContext2D,
        px: number,
        py: number,
        size: number,
        field: number[],
        n: number,
        palette: 'inferno' | 'viridis' | 'diverging',
      ) => void;
    };
    const dummyCtx = {} as CanvasRenderingContext2D;
    // Must return early before touching document.createElement or createImageData
    modal.drawRasterField(dummyCtx, 0, 0, 100, [], 0, 'inferno');
    modal.drawRasterField(dummyCtx, 0, 0, 100, [], -8, 'viridis');
    modal.drawRasterField(dummyCtx, 0, 0, 100, [], Number.NaN, 'diverging');
  });

  it('ProspectorToolkitModal.destroy() calls dispose() to disconnect ResizeObserver and unsubscribe theme store', () => {
    const g = globalThis as Record<string, unknown>;
    const origDocument = g.document;
    const origWindow = g.window;
    let removedKeydown = 0;
    let clearedTimer = 0;
    let disconnected = 0;
    let unsubbed = 0;
    let elRemoved = 0;

    g.document = {
      removeEventListener: (ev: string) => {
        if (ev === 'keydown') removedKeydown += 1;
      },
      contains: () => false,
    };
    g.window = {
      clearTimeout: () => {
        clearedTimer += 1;
      },
    };

    try {
      const modal = Object.create(ProspectorToolkitModal.prototype) as Record<string, unknown>;
      modal.isOpenState = false;
      modal.runTimer = 42;
      modal.runRequestGen = 0;
      modal.runAbortController = null;
      modal.bridgeAbortController = null;
      modal.unsubTheme = () => {
        unsubbed += 1;
      };
      modal.resizeObserver = {
        disconnect: () => {
          disconnected += 1;
        },
      };
      modal.el = {
        remove: () => {
          elRemoved += 1;
        },
      };
      modal.handleKeyDown = () => {};
      modal.opts = {};

      (modal as unknown as ProspectorToolkitModal).destroy();

      assert.equal(removedKeydown, 1);
      assert.equal(clearedTimer, 1);
      assert.equal(disconnected, 1, 'destroy() must disconnect resizeObserver');
      assert.equal(unsubbed, 1, 'destroy() must call unsubTheme()');
      assert.equal(elRemoved, 1);
      assert.equal(modal.resizeObserver, null);
      assert.equal(modal.unsubTheme, null);
    } finally {
      if (origDocument === undefined) delete g.document;
      else g.document = origDocument;
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
    }
  });

  it('guards createImageData against 0x0 payloads in Observatory2DInspector, EazySextractorToolkitModal, and GalfitToolkitModal', () => {
    assert.match(
      readComponent('Observatory2DInspector.ts'),
      /if\s*\(!isValidImageDataDimensions\(pv\.n_pos,\s*pv\.n_vel\)\)\s*return;/,
    );
    assert.match(
      readComponent('EazySextractorToolkitModal.ts'),
      /if\s*\(!isValidImageDataDimensions\(sep\.width,\s*sep\.height\)\)\s*return;/,
    );
    assert.match(
      readComponent('GalfitToolkitModal.ts'),
      /if\s*\(!isValidImageDataDimensions\(r\.width,\s*r\.height\)\)\s*return;/,
    );

    // Behavioral check on Observatory2DInspector.drawPvDiagram with 0x0 payload
    const g = globalThis as Record<string, unknown>;
    const origWindow = g.window;
    g.window = { devicePixelRatio: 2 };
    try {
      const inspector = Object.create(Observatory2DInspector.prototype) as Record<string, unknown>;
      inspector.lastPv = {
        n_pos: 0,
        n_vel: 0,
        vmin: 0,
        vmax: 1,
        values: [],
      };
      inspector.pvCanvas = {
        width: 400,
        height: 200,
        getBoundingClientRect: () => ({ width: 200, height: 100 }),
        getContext: () => ({
          setTransform: () => {},
          fillRect: () => {},
        }),
      };
      (inspector as unknown as Observatory2DInspector).drawPvDiagram();
    } finally {
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
    }
  });

  it('guards ResizeObserver instantiation in MapPanel and IonZoomModal', () => {
    const mapSrc = readComponent('MapPanel.ts');
    assert.match(mapSrc, /private resizeObserver:\s*ResizeObserver\s*\|\s*null\s*=\s*null;/);
    assert.match(mapSrc, /if\s*\(typeof ResizeObserver !== 'undefined'\)/);
    assert.match(mapSrc, /this\.resizeObserver\?\.disconnect\(\)/);

    const ionSrc = readComponent('IonZoomModal.ts');
    assert.match(ionSrc, /if\s*\(typeof ResizeObserver !== 'undefined'\)\s*\{\s*this\.ro = new ResizeObserver/);
  });

  it('enforces HiDPI DPR scaling, ResizeObserver, and cleanup across all 7 toolkit modals', () => {
    const modals = [
      'ColossusToolkitModal.ts',
      'EmceeDynestyToolkitModal.ts',
      'GalpyToolkitModal.ts',
      'HalotoolsToolkitModal.ts',
      'PhoebeToolkitModal.ts',
      'RockstarToolkitModal.ts',
      'TridentYtToolkitModal.ts',
    ];

    for (const file of modals) {
      const src = readComponent(file);
      assert.match(src, /prepareHiDpiCanvas\(/, `${file}: must use prepareHiDpiCanvas() for HiDPI DPR scaling`);
      assert.match(src, /observeElementResize\(/, `${file}: must attach guarded ResizeObserver`);
      assert.match(src, /this\.resizeObserver\?\.disconnect\(\)/, `${file}: must disconnect ResizeObserver on teardown`);
    }
  });

  it('enforces capped DPR, setTransform, and ResizeObserver cleanup in Galfit, CambClass, and Observatory2DInspector', () => {
    for (const file of ['GalfitToolkitModal.ts', 'CambClassToolkitModal.ts']) {
      const src = readComponent(file);
      assert.match(src, /prepareHiDpiCanvas\(/, `${file}: must use prepareHiDpiCanvas()`);
      assert.doesNotMatch(src, /ctx\.scale\(dpr,\s*dpr\)/, `${file}: must not use ctx.scale(dpr, dpr)`);
      assert.match(src, /observeElementResize\(/, `${file}: must attach ResizeObserver`);
      assert.match(src, /this\.resizeObserver\?\.disconnect\(\)/, `${file}: must disconnect ResizeObserver in destroy()`);
    }

    const obsSrc = readComponent('Observatory2DInspector.ts');
    assert.match(obsSrc, /this\.resizeObserver\s*=\s*new ResizeObserver\(/);
    assert.match(obsSrc, /this\.resizeObserver\.observe\(this\.xSparkCanvas\)/);
    assert.match(obsSrc, /this\.resizeObserver\.observe\(this\.ySparkCanvas\)/);
    assert.match(obsSrc, /this\.resizeObserver\.observe\(this\.histCanvas\)/);
    assert.match(obsSrc, /this\.resizeObserver\.observe\(this\.pvCanvas\)/);
    assert.match(obsSrc, /this\.resizeObserver\?\.disconnect\(\)/);
  });

  it('bans compounding ctx.scale(dpr, dpr) across ArchiveCollector, IfuViewer, RadioObservatory, TimeSeriesStudio, RoiBundlePanel, and RascasToolkit', () => {
    const files = [
      'ArchiveCollectorModal.ts',
      'IfuViewerModal.ts',
      'RadioObservatoryModal.ts',
      'TimeSeriesStudioModal.ts',
      'RoiBundlePanel.ts',
      'RascasToolkitModal.ts',
    ];
    for (const file of files) {
      const src = readComponent(file);
      assert.doesNotMatch(
        src,
        /ctx\.scale\(\s*dpr\s*,\s*dpr\s*\)/,
        `${file}: must use ctx.setTransform(dpr, 0, 0, dpr, 0, 0) or prepareHiDpiCanvas() instead of ctx.scale(dpr, dpr)`,
      );
    }
  });

  it('wires Escape keydown dismissal and teardown cleanup in GalaxToolkitModal and RadexToolkitModal', () => {
    for (const file of ['GalaxToolkitModal.ts', 'RadexToolkitModal.ts']) {
      const src = readComponent(file);
      assert.match(src, /consumeEscapeEvent\(/, `${file}: must consume Escape via modalOverlayGuard`);
      assert.match(src, /e\.key === 'Escape'/, `${file}: must check e.key === 'Escape'`);
      assert.match(src, /document\.addEventListener\('keydown',\s*this\.handleKeyDown\)/, `${file}: must attach keydown listener on open`);
      assert.match(src, /document\.removeEventListener\('keydown',\s*this\.handleKeyDown\)/, `${file}: must remove keydown listener on close/destroy`);
    }
  });

  it('removes dead inverted downloadTextFile from utils/sharedHelpers.ts', () => {
    const sharedSrc = readFileSync(resolve(UI_SRC, 'utils', 'sharedHelpers.ts'), 'utf8');
    assert.doesNotMatch(sharedSrc, /export\s+function\s+downloadTextFile\b/);
    assert.match(sharedSrc, /export\s+function\s+hashSeed\b/);
  });

  it('uses getCappedDpr() and syncs backing stores on draw/DPR changes across FitsWorkspace, AnalysisView, and SpectraPane', () => {
    for (const file of ['FitsWorkspace.ts', 'AnalysisView.ts', 'SpectraPane.ts']) {
      const src = readComponent(file);
      assert.match(src, /\bgetCappedDpr\(/, `${file}: must use shared getCappedDpr() for consistent capped DPR`);
      assert.doesNotMatch(
        src,
        /window\.devicePixelRatio/,
        `${file}: must use getCappedDpr() instead of raw window.devicePixelRatio`,
      );
    }

    const g = globalThis as Record<string, unknown>;
    const origWindow = g.window;
    const origDocument = g.document;
    const origGetComputedStyle = g.getComputedStyle;
    g.document = {
      documentElement: {
        getAttribute: () => 'dark',
      },
    };
    g.getComputedStyle = () => ({
      getPropertyValue: () => '',
    });
    try {
      // 1. FitsWorkspace.drawNoMap avoids redundant backing-store writes when dimensions are unchanged
      g.window = { devicePixelRatio: 2 };
      let fw = 300;
      let fh = 150;
      let fWrites = 0;
      const fTransforms: number[][] = [];
      const fitsMock = Object.create(FitsWorkspace.prototype) as Record<string, unknown>;
      fitsMock.canvasEl = {
        get width() {
          return fw;
        },
        set width(v: number) {
          fWrites += 1;
          fw = v;
        },
        get height() {
          return fh;
        },
        set height(v: number) {
          fWrites += 1;
          fh = v;
        },
        getBoundingClientRect: () => ({ width: 400, height: 240 }),
        getContext: () => ({
          setTransform: (...args: number[]) => fTransforms.push(args),
          fillRect: () => {},
          fillText: () => {},
        }),
      };
      (fitsMock as unknown as { drawNoMap: (t: string) => void }).drawNoMap('No map');
      assert.equal(fw, 800);
      assert.equal(fh, 480);
      assert.equal(fWrites, 2);
      assert.deepEqual(fTransforms[0], [2, 0, 0, 2, 0, 0]);
      // Second same-size draw should not reallocate width/height
      (fitsMock as unknown as { drawNoMap: (t: string) => void }).drawNoMap('No map');
      assert.equal(fWrites, 2);

      // 2. AnalysisView.syncCanvasBackingStore updates backing store on DPR change (1x -> 2x) and skips no-op writes
      const avMock = Object.create(AnalysisView.prototype) as {
        syncCanvasBackingStore: (
          canvas: HTMLCanvasElement,
          ctx: CanvasRenderingContext2D,
          cssW: number,
          cssH: number,
          dpr: number,
        ) => void;
      };
      let aw = 300;
      let ah = 150;
      let aWrites = 0;
      const aTransforms: number[][] = [];
      const avCanvas = {
        get width() {
          return aw;
        },
        set width(v: number) {
          aWrites += 1;
          aw = v;
        },
        get height() {
          return ah;
        },
        set height(v: number) {
          aWrites += 1;
          ah = v;
        },
      } as unknown as HTMLCanvasElement;
      const avCtx = {
        setTransform: (...args: number[]) => aTransforms.push(args),
      } as unknown as CanvasRenderingContext2D;

      avMock.syncCanvasBackingStore(avCanvas, avCtx, 500, 300, 1);
      assert.equal(aw, 500);
      assert.equal(ah, 300);
      assert.equal(aWrites, 2);
      // Same size/DPR should not reallocate
      avMock.syncCanvasBackingStore(avCanvas, avCtx, 500, 300, 1);
      assert.equal(aWrites, 2);
      // DPR change to 2x reallocates and updates transform
      avMock.syncCanvasBackingStore(avCanvas, avCtx, 500, 300, 2);
      assert.equal(aw, 1000);
      assert.equal(ah, 600);
      assert.equal(aWrites, 4);
      assert.deepEqual(aTransforms.at(-1), [2, 0, 0, 2, 0, 0]);

      // 3. SpectraPane.draw() syncs canvas backing store before setTransform even if called before resize()
      g.window = { devicePixelRatio: 3 }; // should cap at 2
      let sw = 300;
      let sh = 150;
      let sWrites = 0;
      const sTransforms: number[][] = [];
      const spMock = Object.create(SpectraPane.prototype) as Record<string, unknown>;
      spMock.loadingEl = null;
      spMock.retryBarEl = null;
      spMock.spectra = [];
      spMock.viewMode = 'spectra';
      spMock.canvasWrapCssW = 0;
      spMock.canvasWrapCssH = 0;
      spMock.canvasWrap = { clientWidth: 640, clientHeight: 320 };
      spMock.canvas = {
        get width() {
          return sw;
        },
        set width(v: number) {
          sWrites += 1;
          sw = v;
        },
        get height() {
          return sh;
        },
        set height(v: number) {
          sWrites += 1;
          sh = v;
        },
      };
      spMock.ctx = {
        setTransform: (...args: number[]) => sTransforms.push(args),
        clearRect: () => {},
        fillRect: () => {},
      };
      spMock.ensureFits = () => {};
      spMock.getVisibleSpectra = () => [];

      (spMock as unknown as SpectraPane).draw();
      assert.equal(sw, 1280, 'SpectraPane.draw() must sync canvas.width to capped DPR (640 * 2)');
      assert.equal(sh, 640, 'SpectraPane.draw() must sync canvas.height to capped DPR (320 * 2)');
      assert.equal(sWrites, 2);
      assert.deepEqual(sTransforms[0], [2, 0, 0, 2, 0, 0]);
      // Repeat draw at same size/DPR does not reallocate backing store
      (spMock as unknown as SpectraPane).draw();
      assert.equal(sWrites, 2);
    } finally {
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
      if (origDocument === undefined) delete g.document;
      else g.document = origDocument;
      if (origGetComputedStyle === undefined) delete g.getComputedStyle;
      else g.getComputedStyle = origGetComputedStyle;
    }
  });
});
