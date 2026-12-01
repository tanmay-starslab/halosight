import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  getCappedDpr,
  isValidImageDataDimensions,
  observeElementResize,
  prepareHiDpiCanvas,
} from '../canvasHiDpi';

interface MockCanvasState {
  width: number;
  height: number;
  widthWrites: number;
  heightWrites: number;
  setTransformCalls: Array<[number, number, number, number, number, number]>;
  scaleCalls: Array<[number, number]>;
  rect: { width: number; height: number };
}

function createMockCanvas(initialW = 640, initialH = 320, rectW = 640, rectH = 320): {
  canvas: HTMLCanvasElement;
  state: MockCanvasState;
} {
  const state: MockCanvasState = {
    width: initialW,
    height: initialH,
    widthWrites: 0,
    heightWrites: 0,
    setTransformCalls: [],
    scaleCalls: [],
    rect: { width: rectW, height: rectH },
  };

  const ctx = {
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      state.setTransformCalls.push([a, b, c, d, e, f]);
    },
    scale: (x: number, y: number) => {
      state.scaleCalls.push([x, y]);
    },
  };

  const canvas = {
    get width() {
      return state.width;
    },
    set width(v: number) {
      state.widthWrites += 1;
      state.width = v;
    },
    get height() {
      return state.height;
    },
    set height(v: number) {
      state.heightWrites += 1;
      state.height = v;
    },
    getBoundingClientRect: () => ({
      width: state.rect.width,
      height: state.rect.height,
      top: 0,
      left: 0,
      right: state.rect.width,
      bottom: state.rect.height,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
    getContext: (type: string) => (type === '2d' ? ctx : null),
  } as unknown as HTMLCanvasElement;

  return { canvas, state };
}

function withWindowDpr<T>(dpr: number, fn: () => T): T {
  const g = globalThis as Record<string, unknown>;
  const origWindow = g.window;
  g.window = { devicePixelRatio: dpr };
  try {
    return fn();
  } finally {
    if (origWindow === undefined) delete g.window;
    else g.window = origWindow;
  }
}

describe('canvasHiDpi utilities', () => {
  it('caps devicePixelRatio at 2 and handles invalid values safely', () => {
    assert.equal(withWindowDpr(3, () => getCappedDpr()), 2);
    assert.equal(withWindowDpr(2, () => getCappedDpr()), 2);
    assert.equal(withWindowDpr(1.5, () => getCappedDpr()), 1.5);
    assert.equal(withWindowDpr(0, () => getCappedDpr()), 1);
    assert.equal(withWindowDpr(Number.NaN, () => getCappedDpr()), 1);
  });

  it('returns null without mutating backing store when canvas is hidden/collapsed (< 16px)', () => {
    const { canvas, state } = createMockCanvas(1280, 640, 0, 0);
    withWindowDpr(2, () => {
      for (let i = 0; i < 6; i++) {
        const res = prepareHiDpiCanvas(canvas);
        assert.equal(res, null);
      }
    });
    assert.equal(state.width, 1280);
    assert.equal(state.height, 640);
    assert.equal(state.widthWrites, 0);
    assert.equal(state.heightWrites, 0);
  });

  it('uses fixed fallback CSS dimensions when provided and never compounds canvas.width', () => {
    const { canvas, state } = createMockCanvas(640, 320, 0, 0);
    withWindowDpr(2, () => {
      for (let i = 0; i < 5; i++) {
        const res = prepareHiDpiCanvas(canvas, { fallbackW: 720, fallbackH: 360 });
        assert.ok(res);
        assert.equal(res.w, 720);
        assert.equal(res.h, 360);
        assert.equal(res.dpr, 2);
      }
    });
    assert.equal(state.width, 1440);
    assert.equal(state.height, 720);
    assert.equal(state.widthWrites, 1, 'should allocate backing store only once');
    assert.equal(state.heightWrites, 1, 'should allocate backing store only once');
    assert.equal(state.setTransformCalls.length, 5);
    assert.equal(state.scaleCalls.length, 0);
  });

  it('rounds fractional DPR dimensions, avoids redundant reallocations, and resets transform', () => {
    const { canvas, state } = createMockCanvas(300, 150, 501, 251);
    withWindowDpr(1.25, () => {
      const first = prepareHiDpiCanvas(canvas);
      assert.ok(first);
      assert.equal(first.dpr, 1.25);
      assert.equal(state.width, Math.round(501 * 1.25));
      assert.equal(state.height, Math.round(251 * 1.25));
      assert.equal(state.widthWrites, 1);
      assert.equal(state.heightWrites, 1);

      const second = prepareHiDpiCanvas(canvas);
      assert.ok(second);
      assert.equal(state.widthWrites, 1, 'same-size redraw must not reallocate width');
      assert.equal(state.heightWrites, 1, 'same-size redraw must not reallocate height');
      assert.deepEqual(state.setTransformCalls, [
        [1.25, 0, 0, 1.25, 0, 0],
        [1.25, 0, 0, 1.25, 0, 0],
      ]);
      assert.equal(state.scaleCalls.length, 0);
    });
  });

  it('validates ImageData dimensions against 0, negative, fractional < 1, and non-finite inputs', () => {
    assert.equal(isValidImageDataDimensions(64, 64), true);
    assert.equal(isValidImageDataDimensions(1, 1), true);
    assert.equal(isValidImageDataDimensions(0, 64), false);
    assert.equal(isValidImageDataDimensions(64, 0), false);
    assert.equal(isValidImageDataDimensions(-4, 64), false);
    assert.equal(isValidImageDataDimensions(0.5, 10), false);
    assert.equal(isValidImageDataDimensions(Number.NaN, 10), false);
    assert.equal(isValidImageDataDimensions(Number.POSITIVE_INFINITY, 10), false);
  });

  it('observeElementResize returns null safely when ResizeObserver is undefined', () => {
    const g = globalThis as Record<string, unknown>;
    const origRO = g.ResizeObserver;
    delete g.ResizeObserver;
    try {
      const target = {} as Element;
      const ro = observeElementResize(target, () => {});
      assert.equal(ro, null);
    } finally {
      if (origRO !== undefined) g.ResizeObserver = origRO;
    }
  });
});
