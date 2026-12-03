import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { CosmicObject } from '../../../types';
import {
  computeCoveringFractionBMax,
  computeLosPathBounds,
  computePlotRect,
  computeRadialPlotRanges,
  computeTooltipPosition,
  createPlotMappers,
  drawPlotCardFrame,
  drawPlotGridAndFrame,
  getPhaseBoundsForScale,
  mapObsXToPhysB,
} from '../analysisPlotLayout';

const CGM_OBJ: CosmicObject = {
  id: 'tng50-halo-1',
  name: 'TNG50 Halo 1',
  scale: 'CGM',
  suite: 'TNG50',
  redshift: 0.2,
  massLabel: '10^12 Msun',
  boxSize: 400,
  unit: 'kpc',
  cells: 100000,
  r200c: 220,
};

function assertClose(actual: number, expected: number, eps = 1e-6): void {
  assert.ok(Math.abs(actual - expected) <= eps, `Expected ${actual} to be close to ${expected}`);
}

describe('analysisPlotLayout', () => {
  it('computes interior plot rect with minimum dimension clamping', () => {
    const normal = computePlotRect({ x: 10, y: 20, w: 300, h: 200 }, { left: 60, top: 30, right: 14, bottom: 38 });
    assert.deepEqual(normal, { x: 70, y: 50, w: 226, h: 132 });

    const tiny = computePlotRect({ x: 0, y: 0, w: 40, h: 40 }, { left: 60, top: 30, right: 14, bottom: 38 });
    assert.equal(tiny.w, 60);
    assert.equal(tiny.h, 40);
  });

  it('creates linear coordinate mappers with optional vertical padding', () => {
    const { mapX, mapY } = createPlotMappers({ x: 50, y: 20, w: 200, h: 100 }, 0, 100, 10, 20, 10);
    assertClose(mapX(0), 50);
    assertClose(mapX(50), 150);
    assertClose(mapX(100), 250);
    assertClose(mapY(20), 30);
    assertClose(mapY(10), 110);
    assertClose(mapY(15), 70);
  });

  it('returns canonical phase bounds for each cosmic scale', () => {
    assert.deepEqual(getPhaseBoundsForScale('ISM'), { xMin: -3.2, xMax: 4.2, yMin: 2.0, yMax: 7.4 });
    assert.deepEqual(getPhaseBoundsForScale('ICM'), { xMin: -6.4, xMax: 0.6, yMin: 3.8, yMax: 8.6 });
    assert.deepEqual(getPhaseBoundsForScale('IGM'), { xMin: -7.2, xMax: -0.6, yMin: 3.2, yMax: 7.8 });
    assert.deepEqual(getPhaseBoundsForScale('CGM'), { xMin: -6.4, xMax: 1.2, yMin: 3.4, yMax: 7.8 });
  });

  it('computes LOS path bounds from samples, object geometry, or fallback', () => {
    assert.deepEqual(computeLosPathBounds([{ s_kpc: -120 }, { s_kpc: 15 }, { s_kpc: 140 }], CGM_OBJ), {
      sMin: -120,
      sMax: 140,
    });
    const fromObj = computeLosPathBounds([], CGM_OBJ);
    assert.ok(fromObj.sMin < 0);
    assertClose(fromObj.sMax, -fromObj.sMin);
    assert.deepEqual(computeLosPathBounds([], null), { sMin: -200, sMax: 200 });
  });

  it('computes radial plot ranges incorporating reference profile and observational error bars', () => {
    const ranges = computeRadialPlotRanges(
      [
        { bPhys: 30, logN: 14.5 },
        { bPhys: 180, logN: 13.2 },
      ],
      150,
      [
        { b: 40, p25: 13.0, p75: 15.0 },
        { b: 220, p25: 12.1, p75: 13.8 },
      ],
      'CGM',
      'CGM',
      [{ y: 15.8, y_err_lo: 0.2, y_err_hi: 0.4 }],
    );
    assert.equal(ranges.bMin, 0);
    assertClose(ranges.bMax, 220 * 1.05);
    assert.ok(ranges.yMin <= 12.0);
    assert.ok(ranges.yMax >= 16.5);
  });

  it('enforces minimum vertical span and defaults on empty radial data', () => {
    const empty = computeRadialPlotRanges([], 100, [], null, 'CGM', []);
    assert.ok(empty.yMin <= 12.0);
    assert.ok(empty.yMax >= 16.0);

    const flat = computeRadialPlotRanges([{ bPhys: 10, logN: 14.0 }], 100, [], null, 'CGM', []);
    assert.ok(flat.yMax - flat.yMin >= 2.8);
  });

  it('computes covering fraction bMax honoring scale and reference bins', () => {
    const bMax = computeCoveringFractionBMax(
      [{ bPhys: 110 }],
      100,
      [{ bHi: 240 }],
      'CGM',
      'CGM',
    );
    assertClose(bMax, 240 * 1.05);

    const ignoredCrossScale = computeCoveringFractionBMax(
      [{ bPhys: 110 }],
      100,
      [{ bHi: 900 }],
      'ICM',
      'CGM',
    );
    assertClose(ignoredCrossScale, 110 * 1.05);
  });

  it('maps observational survey X coordinates into physical impact parameters', () => {
    assertClose(mapObsXToPhysB(0.5, null, { x_unit: 'R/R_vir' }, CGM_OBJ, 'kpc', 200), 100);
    assertClose(mapObsXToPhysB(0.5, 90, { x_unit: 'R/R200' }, { ...CGM_OBJ, r200c: undefined }, 'kpc', null), 90);
    assertClose(mapObsXToPhysB(150, null, { x_unit: 'kpc' }, CGM_OBJ, 'kpc', null), 150);
    assertClose(mapObsXToPhysB(1000, null, { x_unit: 'kpc' }, CGM_OBJ, 'Mpc', null), 1);
    assert.equal(mapObsXToPhysB(42, null, { x_unit: 'deg' }, CGM_OBJ, 'kpc', null), 42);
  });

  it('clamps tooltip coordinates inside card rect or grid container', () => {
    const card = { x: 10, y: 10, w: 300, h: 200 };
    const rightEdge = computeTooltipPosition(290, 50, 120, 30, 600, 400, 0, 0, card);
    assert.ok(rightEdge.tipX <= 10 + 300 - 120 - 8);
    assert.ok(rightEdge.tipX >= 10 + 8);

    const noClamp = computeTooltipPosition(580, 10, 120, 30, 600, 400, 0, 0);
    assert.equal(noClamp.tipX, 600 - 120 - 8);
    assert.equal(noClamp.tipY, 24);
  });

  it('draws card frame and plot gridlines with expected canvas calls', () => {
    let roundRectArgs: number[] = [];
    let fillCount = 0;
    let strokeCount = 0;
    let moveCount = 0;
    let lineCount = 0;
    let strokeRectArgs: number[] = [];

    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 0,
      beginPath: () => {},
      roundRect: (...args: number[]) => {
        roundRectArgs = args;
      },
      fill: () => {
        fillCount++;
      },
      stroke: () => {
        strokeCount++;
      },
      moveTo: () => {
        moveCount++;
      },
      lineTo: () => {
        lineCount++;
      },
      strokeRect: (...args: number[]) => {
        strokeRectArgs = args;
      },
    } as unknown as CanvasRenderingContext2D;

    drawPlotCardFrame(ctx, { x: 4, y: 8, w: 200, h: 120 }, '#111', '#333', 8);
    assert.deepEqual(roundRectArgs, [4, 8, 200, 120, 8]);
    assert.equal(fillCount, 1);
    assert.equal(strokeCount, 1);

    drawPlotGridAndFrame(
      ctx,
      { x: 50, y: 20, w: 100, h: 80 },
      [0, 50, 100],
      [0, 50],
      (v) => 50 + v,
      (v) => 100 - v,
      '#222',
      '#444',
    );
    assert.equal(moveCount, 3);
    assert.equal(lineCount, 3);
    assert.deepEqual(strokeRectArgs, [50.5, 20.5, 99, 79]);
  });
});
