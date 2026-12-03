import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  drawRightAlignedLegendItems,
  fitsHeaderRightLegend,
  selectTitleAndCompareLegend,
} from '../analysisPlotLegend';

describe('analysisPlotLegend', () => {
  it('selects longest non-overlapping title and compare-legend variant', () => {
    const measure = (s: string) => s.length * 7;
    const titles = ['Radial Column Density — OVI', 'Radial — OVI', 'OVI vs. b'];
    const legends = [
      { act: 'Active: HaloLongName', refLbl: 'Ref: OtherHaloLong' },
      { act: 'Active: Halo', refLbl: 'Ref: Other' },
      { act: 'Active', refLbl: 'Ref' },
    ];

    const wide = selectTitleAndCompareLegend(titles, legends, 60, 700, 12, measure, measure);
    assert.equal(wide.title, titles[0]);
    assert.deepEqual(wide.legend, legends[0]);

    const medium = selectTitleAndCompareLegend(titles, legends, 60, 420, 12, measure, measure);
    assert.equal(medium.title, titles[0]);
    assert.deepEqual(medium.legend, legends[2]);

    const narrow = selectTitleAndCompareLegend(titles, legends, 60, 140, 12, measure, measure);
    assert.equal(narrow.title, titles[2]);
    assert.equal(narrow.legend, null);
  });

  it('checks horizontal header right-legend fit accurately', () => {
    assert.equal(fitsHeaderRightLegend(60, 150, 120, 360, 16), true);
    assert.equal(fitsHeaderRightLegend(60, 150, 120, 340, 16), false);
  });

  it('draws right-aligned legend items from right to left and restores textAlign', () => {
    const calls: Array<{ text: string; x: number; y: number; color: string }> = [];
    const mockCtx = {
      font: '',
      textAlign: 'left',
      fillStyle: '',
      measureText: (t: string) => ({ width: t.length * 6 }),
      fillText(text: string, x: number, y: number) {
        calls.push({ text, x, y, color: String(mockCtx.fillStyle) });
      },
    };
    const ctx = mockCtx as unknown as CanvasRenderingContext2D;

    drawRightAlignedLegendItems(
      ctx,
      [
        { text: 'Hot', color: '#f00' },
        { text: 'Warm', color: '#fa0' },
        { text: 'Cold', color: '#0af' },
      ],
      400,
      18.5,
      12,
      '500 11.5px monospace',
    );

    assert.deepEqual(calls, [
      { text: 'Hot', x: 400, y: 18.5, color: '#f00' },
      { text: 'Warm', x: 400 - 18 - 12, y: 18.5, color: '#fa0' },
      { text: 'Cold', x: 400 - 18 - 12 - 24 - 12, y: 18.5, color: '#0af' },
    ]);
    assert.equal(ctx.textAlign, 'left');
  });
});
