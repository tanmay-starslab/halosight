import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  drawCardFrame,
  drawDashedRefLineWithLabel,
  drawPlotGridAndFrame,
  drawPlotHint,
  drawTagPill,
  drawVerticalColorbar,
  drawVerticalHoverCrosshair,
  drawXAxisTicksAndLabel,
  drawYAxisTicksAndLabel,
} from '../analysisCanvasPrimitives';
import type { AnalysisPalette, PlotRect } from '../analysisTypes';

interface RecordedCall {
  op: string;
  args: unknown[];
}

function createMockCtx() {
  const calls: RecordedCall[] = [];
  const gradientStops: Array<{ offset: number; color: string }> = [];
  const state: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };

  const ctx = {
    get fillStyle() {
      return state.fillStyle;
    },
    set fillStyle(v: unknown) {
      state.fillStyle = v;
    },
    get strokeStyle() {
      return state.strokeStyle;
    },
    set strokeStyle(v: unknown) {
      state.strokeStyle = v;
    },
    get lineWidth() {
      return state.lineWidth;
    },
    set lineWidth(v: unknown) {
      state.lineWidth = v;
    },
    get lineJoin() {
      return state.lineJoin;
    },
    set lineJoin(v: unknown) {
      state.lineJoin = v;
    },
    get font() {
      return state.font;
    },
    set font(v: unknown) {
      state.font = v;
    },
    get textAlign() {
      return state.textAlign;
    },
    set textAlign(v: unknown) {
      state.textAlign = v;
    },
    get textBaseline() {
      return state.textBaseline;
    },
    set textBaseline(v: unknown) {
      state.textBaseline = v;
    },
    save() {
      calls.push({ op: 'save', args: [] });
    },
    restore() {
      calls.push({ op: 'restore', args: [] });
    },
    beginPath() {
      calls.push({ op: 'beginPath', args: [] });
    },
    moveTo(x: number, y: number) {
      calls.push({ op: 'moveTo', args: [x, y] });
    },
    lineTo(x: number, y: number) {
      calls.push({ op: 'lineTo', args: [x, y] });
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      calls.push({ op: 'arc', args: [x, y, r, s, e] });
    },
    roundRect(x: number, y: number, w: number, h: number, r: number) {
      calls.push({ op: 'roundRect', args: [x, y, w, h, r] });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      calls.push({ op: 'fillRect', args: [x, y, w, h] });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      calls.push({ op: 'strokeRect', args: [x, y, w, h] });
    },
    fill() {
      calls.push({ op: 'fill', args: [state.fillStyle] });
    },
    stroke() {
      calls.push({ op: 'stroke', args: [state.strokeStyle] });
    },
    setLineDash(dash: number[]) {
      calls.push({ op: 'setLineDash', args: [[...dash]] });
    },
    translate(x: number, y: number) {
      calls.push({ op: 'translate', args: [x, y] });
    },
    rotate(angle: number) {
      calls.push({ op: 'rotate', args: [angle] });
    },
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      calls.push({ op: 'fillText', args: maxWidth === undefined ? [text, x, y] : [text, x, y, maxWidth] });
    },
    strokeText(text: string, x: number, y: number) {
      calls.push({ op: 'strokeText', args: [text, x, y] });
    },
    measureText(text: string) {
      return { width: text.length * 7 };
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      calls.push({ op: 'createLinearGradient', args: [x0, y0, x1, y1] });
      return {
        addColorStop(offset: number, color: string) {
          gradientStops.push({ offset, color });
        },
      };
    },
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    calls,
    gradientStops,
    state,
  };
}

const mockPal: Pick<
  AnalysisPalette,
  'cardBg' | 'borderHairline' | 'gridLine' | 'textMuted' | 'textSecondary'
> = {
  cardBg: '#111216',
  borderHairline: 'rgba(255,255,255,0.1)',
  gridLine: 'rgba(255,255,255,0.06)',
  textMuted: '#7f8696',
  textSecondary: '#b0b5c0',
};

const card: PlotRect = { x: 0, y: 0, w: 400, h: 240 };
const plot: PlotRect = { x: 60, y: 30, w: 300, h: 160 };

describe('analysisCanvasPrimitives', () => {
  it('drawCardFrame renders a rounded card rectangle with fill and hairline stroke', () => {
    const { ctx, calls } = createMockCtx();
    drawCardFrame(ctx, card, mockPal, 8);
    const rr = calls.find((c) => c.op === 'roundRect');
    assert.deepEqual(rr?.args, [0, 0, 400, 240, 8]);
    assert.equal(calls.filter((c) => c.op === 'fill').length, 1);
    assert.equal(calls.filter((c) => c.op === 'stroke').length, 1);
  });

  it('drawPlotGridAndFrame snaps in-bounds gridlines to half-pixels and strokes border frame', () => {
    const { ctx, calls } = createMockCtx();
    const mapX = (v: number) => plot.x + v * 100;
    const mapY = (v: number) => plot.y + v * 50;
    drawPlotGridAndFrame(ctx, plot, mockPal, [-1, 0, 1.2, 4], [0, 2, 5], mapX, mapY);

    const moves = calls.filter((c) => c.op === 'moveTo');
    // xTicks in bounds: 0 (60.5), 1.2 (180.5). yTicks in bounds: 0 (30.5), 2 (130.5)
    assert.equal(moves.length, 4);
    assert.deepEqual(moves[0].args, [60.5, 30]);
    assert.deepEqual(moves[1].args, [180.5, 30]);
    assert.deepEqual(moves[2].args, [60, 30.5]);
    assert.deepEqual(moves[3].args, [60, 130.5]);

    const border = calls.find((c) => c.op === 'strokeRect');
    assert.deepEqual(border?.args, [60.5, 30.5, 299, 159]);
  });

  it('drawXAxisTicksAndLabel skips out-of-bounds ticks and renders axis label', () => {
    const { ctx, calls } = createMockCtx();
    const mapX = (v: number) => plot.x + v * 100;
    drawXAxisTicksAndLabel(ctx, plot, mockPal, [-1, 0, 1, 2, 5], mapX, 'Path Length s [kpc]', {
      useMathLabel: false,
    });
    const texts = calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]);
    assert.deepEqual(texts, ['0', '1', '2', 'Path Length s [kpc]']);
  });

  it('drawYAxisTicksAndLabel supports both left and right sides with rotation', () => {
    const left = createMockCtx();
    drawYAxisTicksAndLabel(
      left.ctx,
      plot,
      card,
      mockPal,
      [0, 0.5, 1.0],
      (v) => plot.y + (1 - v) * plot.h,
      'f_c',
      { side: 'left', useMathLabel: false, formatTick: (v) => v.toFixed(2) },
    );
    const leftRotate = left.calls.find((c) => c.op === 'rotate');
    assert.equal(leftRotate?.args[0], -Math.PI / 2);
    assert.deepEqual(
      left.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]),
      ['0.00', '0.50', '1.00', 'f_c'],
    );

    const right = createMockCtx();
    drawYAxisTicksAndLabel(
      right.ctx,
      plot,
      card,
      mockPal,
      [4, 6],
      (v) => plot.y + (1 - (v - 4) / 2) * plot.h,
      'log₁₀ T [K]',
      { side: 'right', useMathLabel: false },
    );
    const rightRotate = right.calls.find((c) => c.op === 'rotate');
    assert.equal(rightRotate?.args[0], Math.PI / 2);
    assert.deepEqual(
      right.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]),
      ['4', '6', 'log₁₀ T [K]'],
    );
  });

  it('drawVerticalColorbar draws gradient and stepped modes with title and labels', () => {
    const gradMock = createMockCtx();
    drawVerticalColorbar(gradMock.ctx, {
      x: 370,
      y: 48,
      w: 8,
      h: 100,
      mode: 'gradient',
      steps: 4,
      colorAt: (f) => `rgb(${Math.round(f * 255)},0,0)`,
      borderColor: '#333',
      title: { text: 'f(OVI)', x: 370, y: 32, color: '#ccc', maxWidth: 40 },
      labels: [
        { text: '1.00', y: 53 },
        { text: '0.00', y: 143 },
      ],
      labelColor: '#999',
    });
    assert.equal(gradMock.gradientStops.length, 5);
    assert.equal(gradMock.calls.filter((c) => c.op === 'roundRect').length, 1);
    assert.deepEqual(
      gradMock.calls.filter((c) => c.op === 'fillText').map((c) => c.args[0]),
      ['f(OVI)', '1.00', '0.00'],
    );

    const stepMock = createMockCtx();
    drawVerticalColorbar(stepMock.ctx, {
      x: 370,
      y: 40,
      w: 8,
      h: 80,
      mode: 'steps',
      steps: 10,
      colorAt: () => '#4488cc',
      borderColor: '#555',
      labels: [{ text: '15.0', y: 40, baseline: 'top' }],
      labelColor: '#999',
    });
    assert.equal(stepMock.calls.filter((c) => c.op === 'fillRect').length, 10);
    assert.equal(stepMock.calls.filter((c) => c.op === 'strokeRect').length, 1);
  });

  it('drawDashedRefLineWithLabel draws horizontal/vertical dashed lines and halo labels', () => {
    const { ctx, calls } = createMockCtx();
    drawDashedRefLineWithLabel(ctx, {
      orientation: 'horizontal',
      coord: 100.5,
      plot,
      strokeStyle: '#aaa',
      dash: [5, 4],
      label: {
        text: 'v = 0 km/s',
        x: plot.x + plot.w - 6,
        y: 97.5,
        align: 'right',
        baseline: 'bottom',
        textColor: '#eee',
        haloColor: '#111',
      },
    });
    const dashes = calls.filter((c) => c.op === 'setLineDash').map((c) => c.args[0]);
    assert.deepEqual(dashes, [[5, 4], []]);
    assert.equal(calls.filter((c) => c.op === 'strokeText').length, 1);
    assert.equal(calls.filter((c) => c.op === 'fillText').length, 1);
  });

  it('drawVerticalHoverCrosshair draws vertical guide, optional outer ring, and dots', () => {
    const { ctx, calls } = createMockCtx();
    drawVerticalHoverCrosshair(ctx, {
      x: 180,
      plot,
      lineColor: '#fbbf24',
      cardBg: '#111',
      dots: [
        { y: 90, fill: '#f59e0b', outerRingColor: '#fbbf24', outerRingRadius: 7.2 },
        { y: 120, fill: '#22d3ee' },
      ],
    });
    // 1 outer ring arc + 2 dot arcs = 3 arcs
    assert.equal(calls.filter((c) => c.op === 'arc').length, 3);
  });

  it('drawPlotHint respects export flag and minimum plot dimensions', () => {
    const hiddenExport = createMockCtx();
    drawPlotHint(hiddenExport.ctx, plot, mockPal, 'Hint', { isExport: true });
    assert.equal(hiddenExport.calls.length, 0);

    const hiddenSmall = createMockCtx();
    drawPlotHint(hiddenSmall.ctx, { x: 0, y: 0, w: 200, h: 120 }, mockPal, 'Hint');
    assert.equal(hiddenSmall.calls.length, 0);

    const visible = createMockCtx();
    drawPlotHint(visible.ctx, plot, mockPal, 'Hover to inspect');
    assert.equal(visible.calls.filter((c) => c.op === 'fillText').length, 1);
  });

  it('drawTagPill flips left near right edge and clamps vertically inside plot', () => {
    const { ctx } = createMockCtx();
    const nearRight = drawTagPill(ctx, {
      text: 'logN 15.20',
      anchorX: plot.x + plot.w - 5,
      anchorY: plot.y,
      plot,
      fillStyle: '#111',
      strokeStyle: '#dca843',
      textColor: '#f0cb78',
    });
    assert.ok(nearRight.x < plot.x + plot.w - 5, 'should flip pill to the left of anchor');
    assert.ok(nearRight.y >= plot.y + 4, 'should clamp y to top padding');
  });
});
