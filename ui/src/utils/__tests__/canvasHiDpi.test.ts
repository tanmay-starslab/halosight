import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  bindHiDpiCanvasResize,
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

  it('excludes border and padding from getBoundingClientRect to prevent height:auto aspect drift', () => {
    const g = globalThis as Record<string, unknown>;
    const origWindow = g.window;
    const contentW = 698;
    const borderPx = 1;
    let backingW = 680;
    let backingH = 440;
    let widthWrites = 0;
    let heightWrites = 0;

    const canvas = {
      get width() {
        return backingW;
      },
      set width(v: number) {
        widthWrites += 1;
        backingW = v;
      },
      get height() {
        return backingH;
      },
      set height(v: number) {
        heightWrites += 1;
        backingH = v;
      },
      getBoundingClientRect: () => {
        // Simulate CSS `width: 100%; height: auto; border: 1px solid ...`
        const contentH = contentW * (backingH / backingW);
        return {
          width: contentW + borderPx * 2,
          height: contentH + borderPx * 2,
          top: 0,
          left: 0,
          right: contentW + borderPx * 2,
          bottom: contentH + borderPx * 2,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      },
      getContext: (type: string) =>
        type === '2d'
          ? {
              setTransform: () => {},
            }
          : null,
    } as unknown as HTMLCanvasElement;

    g.window = {
      devicePixelRatio: 2,
      getComputedStyle: () => ({
        borderLeftWidth: `${borderPx}px`,
        borderRightWidth: `${borderPx}px`,
        borderTopWidth: `${borderPx}px`,
        borderBottomWidth: `${borderPx}px`,
        paddingLeft: '0px',
        paddingRight: '0px',
        paddingTop: '0px',
        paddingBottom: '0px',
      }),
    };

    try {
      const expectedH = Math.round(contentW * (440 / 680));
      for (let i = 0; i < 10; i++) {
        const setup = prepareHiDpiCanvas(canvas);
        assert.ok(setup);
        assert.equal(setup.w, contentW);
        assert.equal(setup.h, expectedH);
      }
      assert.equal(backingW, contentW * 2);
      assert.equal(backingH, expectedH * 2);
      assert.equal(widthWrites, 1, 'bordered height:auto canvas must stabilize after 1 resize');
      assert.equal(heightWrites, 1, 'bordered height:auto canvas must not drift toward a square');
    } finally {
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
    }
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

  it('bindHiDpiCanvasResize observes, supports debouncing, and disconnects idempotently', () => {
    const g = globalThis as Record<string, unknown>;
    const origRO = g.ResizeObserver;
    const origWindow = g.window;

    let observedTarget: Element | null = null;
    let disconnectCount = 0;
    let triggerResize: (() => void) | null = null;
    let scheduledFn: (() => void) | null = null;
    let clearedCount = 0;

    class FakeResizeObserver {
      private cb: () => void;
      constructor(cb: () => void) {
        this.cb = cb;
      }
      observe(el: Element): void {
        observedTarget = el;
        triggerResize = () => this.cb();
      }
      disconnect(): void {
        disconnectCount += 1;
      }
    }

    g.ResizeObserver = FakeResizeObserver;
    g.window = {
      setTimeout: (fn: () => void) => {
        scheduledFn = fn;
        return 7;
      },
      clearTimeout: () => {
        clearedCount += 1;
      },
    };

    try {
      const fakeCanvas = {} as HTMLCanvasElement;
      let redraws = 0;
      const dispose = bindHiDpiCanvasResize(fakeCanvas, () => {
        redraws += 1;
      }, { debounceMs: 50 });

      assert.equal(observedTarget, fakeCanvas);
      assert.ok(triggerResize);
      (triggerResize as () => void)();
      (triggerResize as () => void)();
      assert.equal(clearedCount, 1);
      assert.equal(redraws, 0);
      assert.ok(scheduledFn);
      (scheduledFn as () => void)();
      assert.equal(redraws, 1);

      dispose();
      dispose(); // idempotent
      assert.equal(disconnectCount, 1);
    } finally {
      if (origRO === undefined) delete g.ResizeObserver;
      else g.ResizeObserver = origRO;
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
    }
  });
});
