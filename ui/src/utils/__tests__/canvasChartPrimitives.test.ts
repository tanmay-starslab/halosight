import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  computeLinearTicks,
  drawChartBackground,
  drawChartEmptyState,
  drawChartFrameAndGrid,
  drawChartLegend,
  readCanvasChartTheme,
} from '../canvasChartPrimitives';

function createRecordingCtx() {
  const ops: string[] = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    fillRect: (x: number, y: number, w: number, h: number) => ops.push(`fillRect:${x},${y},${w},${h}`),
    strokeRect: (x: number, y: number, w: number, h: number) => ops.push(`strokeRect:${x},${y},${w},${h}`),
    setLineDash: (d: number[]) => ops.push(`dash:${d.join(',')}`),
    beginPath: () => ops.push('beginPath'),
    moveTo: () => ops.push('moveTo'),
    lineTo: () => ops.push('lineTo'),
    stroke: () => ops.push('stroke'),
    fillText: (text: string) => ops.push(`fillText:${text}`),
    measureText: (text: string) => ({ width: text.length * 7 }),
  } as unknown as CanvasRenderingContext2D;
  return { ctx, ops };
}

describe('canvasChartPrimitives', () => {
  it('returns distinct dark and light palettes', () => {
    const dark = readCanvasChartTheme(false);
    const light = readCanvasChartTheme(true);
    assert.equal(dark.isLight, false);
    assert.equal(light.isLight, true);
    assert.notEqual(dark.bg, light.bg);
    assert.notEqual(dark.text, light.text);
  });

  it('computes nice linear ticks and handles degenerate/non-finite ranges', () => {
    assert.deepEqual(computeLinearTicks(0, 100, 5), [0, 20, 40, 60, 80, 100]);
    assert.deepEqual(computeLinearTicks(5, 5, 4), [5]);
    assert.deepEqual(computeLinearTicks(Number.NaN, 10, 4), []);
  });

  it('draws background, frame/grid, empty state, and legend cleanly', () => {
    const theme = readCanvasChartTheme(false);
    const { ctx, ops } = createRecordingCtx();

    drawChartBackground(ctx, 400, 200, theme);
    assert.ok(ops.includes('fillRect:0,0,400,200'));

    drawChartFrameAndGrid(ctx, { x: 40, y: 20, w: 320, h: 140 }, [0, 50, 100], [0, 1], theme);
    assert.ok(ops.includes('strokeRect:40,20,320,140'));
    assert.ok(ops.some((op) => op.startsWith('dash:3,3')));

    drawChartEmptyState(ctx, 400, 200, 'No data yet', theme);
    assert.ok(ops.includes('fillText:No data yet'));

    drawChartLegend(
      ctx,
      [
        { label: 'Observed', color: '#38bdf8' },
        { label: 'Model', color: '#fbbf24', dashed: true },
      ],
      { x: 40, y: 20, w: 320, h: 140 },
      'top-right',
      theme,
    );
    assert.ok(ops.includes('fillText:Observed'));
    assert.ok(ops.includes('fillText:Model'));
  });
});
