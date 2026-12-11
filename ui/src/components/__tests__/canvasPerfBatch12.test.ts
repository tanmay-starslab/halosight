// Source-level on purpose: rAF coalescing, offscreen static layers and LUT caches are internal perf wiring in eight large canvas components that happy-dom stubs cannot time or rasterise; real behaviour of the helpers covered by utils/__tests__/canvasPerf.test.ts (adoption by each component is source-checked only, no browser job covers it).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

const UI_SRC = resolve(process.cwd(), 'src');

function readComponent(name: string): string {
  return readFileSync(resolve(UI_SRC, 'components', name), 'utf8');
}

describe('Core Perf Batch 12 Canvas2D & UI interaction regressions', () => {
  it('SpectraPane uses rAF coalescing, cached dimensions, and offscreen static layer for hover', () => {
    const src = readComponent('SpectraPane.ts');
    assert.match(src, /pointerMoveScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /ensureStaticLayer\(this\.staticLayer/);
    assert.match(src, /drawSpectraHoverOverlay\(/);
    assert.match(src, /this\.pointerMoveScheduler\?\.cancel\(\)/);
  });

  it('AnalysisView caches CSS palette, rAF-coalesces pointer/slider events, and avoids tooltip layout thrashing', () => {
    const src = readComponent('AnalysisView.ts');
    assert.match(src, /cachedAnalysisPalette\s*=\s*createCachedThemePalette/);
    assert.match(src, /radialMoveScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /phaseMoveScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /fcSliderScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /this\.lastTooltipText/);
    assert.match(src, /private draw\(target:\s*'both'\s*\|\s*'radial'\s*\|\s*'phase'\s*=\s*'both'\)/);
  });

  it('IonZoomModal caches CSS palette, rAF-coalesces pointer/slider handlers, and uses Voigt offscreen static layer', () => {
    const src = readComponent('IonZoomModal.ts');
    assert.match(src, /cachedZoomPalette\s*=\s*createCachedThemePalette/);
    assert.match(src, /sliderDrawScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /pointerMoveScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /ensureStaticLayer\(this\.voigtStaticLayer/);
    assert.match(src, /drawVoigtHoverOverlay\(/);
  });

  it('Observatory2DInspector rAF-coalesces pointer/sliders, reuses profiler buffers, and caches PV raster with LUT', () => {
    const src = readComponent('Observatory2DInspector.ts');
    assert.match(src, /redrawScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /moveScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /sparkSizeCache/);
    assert.match(src, /ensureRasterBuffer\(this\.pvRasterBuf/);
    assert.match(src, /getCachedRgbLut256\(this\.pvCmapLutCache/);
  });

  it('IfuViewerModal caches rasterized moment maps with reusable ImageData and 256-entry RGB LUT', () => {
    const src = readComponent('IfuViewerModal.ts');
    assert.match(src, /mapRasterCache/);
    assert.match(src, /ensureRasterBuffer\(/);
    assert.match(src, /getCachedRgbLut256\(this\.paletteLutCache/);
  });

  it('TimeSeriesStudioModal reuses offscreen ImageData and uses gamma-baked 256-entry RGB LUT', () => {
    const src = readComponent('TimeSeriesStudioModal.ts');
    assert.match(src, /offscreenImageData/);
    assert.match(src, /getCachedRgbLut256\(/);
    assert.match(src, /TS_PERCEPTUAL_GAMMA/);
    const renderIdx = src.indexOf('private renderFrameToCanvas(');
    assert.ok(renderIdx > 0);
    const loopIdx = src.indexOf('for (let i = 0; i < total; i++)', renderIdx);
    assert.ok(loopIdx > renderIdx);
    const loopChunk = src.slice(loopIdx, loopIdx + 600);
    assert.doesNotMatch(loopChunk, /Math\.pow\(/);
    assert.doesNotMatch(loopChunk, /sampleRgb\(/);
  });

  it('VoigtLabModal debounces + aborts line-catalog fetches and uses rAF + offscreen static layer for hover', () => {
    const src = readComponent('VoigtLabModal.ts');
    assert.match(src, /scheduleLineIdQuery\(/);
    assert.match(src, /lineIdAbortCtrl/);
    assert.match(src, /lineIdReqSeq/);
    assert.match(src, /signal:\s*ctrl\.signal/);
    assert.match(src, /pointerMoveScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /this\.pointerMoveScheduler\.flush\(\)/);
    assert.match(src, /ensureStaticLayer\(this\.staticLayer/);
  });

  it('ScalingExplorerModal rAF-coalesces mousemove, skips unchanged hoverCard rebuilds, and caches static scatter layer', () => {
    const src = readComponent('ScalingExplorerModal.ts');
    assert.match(src, /moveScheduler\s*=\s*createRafScheduler/);
    assert.match(src, /if \(hit === this\.hoveredPoint\)/);
    assert.match(src, /if \(hit === this\.suppHoveredPoint\)/);
    assert.match(src, /lastHoverCardKey/);
    assert.match(src, /ensureStaticLayer\(this\.staticLayer/);
  });
});
