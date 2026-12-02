import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildRgbLut256,
  bumpThemePaletteRevision,
  createCachedThemePalette,
  createRafScheduler,
  ensureRasterBuffer,
  ensureStaticLayer,
  getCachedRgbLut256,
} from '../canvasPerf';

describe('canvasPerf utilities', () => {
  it('createRafScheduler coalesces burst schedule() calls into one frame and supports cancel/flush', () => {
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;

    let nextId = 1;
    const queued = new Map<number, FrameRequestCallback>();
    let cancelledCount = 0;

    globalThis.requestAnimationFrame = (cb: FrameRequestCallback): number => {
      const id = nextId++;
      queued.set(id, cb);
      return id;
    };
    globalThis.cancelAnimationFrame = (id: number): void => {
      if (queued.delete(id)) cancelledCount++;
    };

    try {
      let runs = 0;
      const sched = createRafScheduler(() => {
        runs++;
      });

      assert.equal(sched.isPending(), false);
      sched.schedule();
      sched.schedule();
      sched.schedule();
      assert.equal(sched.isPending(), true);
      assert.equal(queued.size, 1, 'multiple schedule() calls must coalesce to 1 rAF');

      for (const [id, cb] of Array.from(queued.entries())) {
        queued.delete(id);
        cb(16.6);
      }
      assert.equal(runs, 1);
      assert.equal(sched.isPending(), false);

      sched.schedule();
      assert.equal(sched.isPending(), true);
      sched.cancel();
      assert.equal(sched.isPending(), false);
      assert.equal(cancelledCount, 1);
      assert.equal(queued.size, 0);

      sched.schedule();
      sched.flush();
      assert.equal(runs, 2);
      assert.equal(sched.isPending(), false);
      assert.equal(queued.size, 0);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
    }
  });

  it('buildRgbLut256 and getCachedRgbLut256 bake gamma and memoize by colormap + gamma', () => {
    const sampleLinear = (t: number): [number, number, number] => [
      Math.round(t * 255),
      Math.round((1 - t) * 255),
      128,
    ];
    const lutLinear = buildRgbLut256(sampleLinear, 1);
    assert.equal(lutLinear.length, 256 * 3);
    assert.equal(lutLinear[0], 0);
    assert.equal(lutLinear[1], 255);
    assert.equal(lutLinear[2], 128);
    assert.equal(lutLinear[255 * 3], 255);
    assert.equal(lutLinear[255 * 3 + 1], 0);

    const lutGamma = buildRgbLut256(sampleLinear, 0.88);
    assert.ok(lutGamma[128 * 3] > lutLinear[128 * 3], 'gamma < 1 must lift midtones');

    const cache = new WeakMap<object, Map<number, Uint8ClampedArray>>();
    const key = { name: 'magma' };
    const a = getCachedRgbLut256(cache, key, sampleLinear, 0.88);
    const b = getCachedRgbLut256(cache, key, sampleLinear, 0.88);
    const c = getCachedRgbLut256(cache, key, sampleLinear, 1.0);
    assert.equal(a, b, 'same key + gamma must return cached Uint8ClampedArray');
    assert.notEqual(a, c, 'different gamma must return distinct LUT');
  });

  it('ensureRasterBuffer and ensureStaticLayer reuse offscreen buffers when dimensions match', () => {
    const origDoc = globalThis.document;
    let canvasCreates = 0;
    let imageDataCreates = 0;

    (globalThis as unknown as { document: unknown }).document = {
      createElement(tag: string) {
        assert.equal(tag, 'canvas');
        canvasCreates++;
        const canvas = {
          width: 0,
          height: 0,
          getContext(type: string) {
            if (type !== '2d') return null;
            return {
              createImageData(w: number, h: number) {
                imageDataCreates++;
                return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
              },
            };
          },
        };
        return canvas;
      },
    };

    try {
      assert.equal(ensureRasterBuffer(null, 0, 10), null);
      assert.equal(ensureRasterBuffer(null, 10, -1), null);

      const b1 = ensureRasterBuffer(null, 64, 64);
      assert.ok(b1);
      assert.equal(canvasCreates, 1);
      assert.equal(imageDataCreates, 1);

      const b2 = ensureRasterBuffer(b1, 64, 64);
      assert.equal(b2, b1, 'same dimensions must reuse exact buffer');
      assert.equal(canvasCreates, 1);
      assert.equal(imageDataCreates, 1);

      const b3 = ensureRasterBuffer(b2, 128, 64);
      assert.ok(b3);
      assert.equal(b3.canvas, b1.canvas, 'resize should reuse existing canvas element');
      assert.equal(canvasCreates, 1);
      assert.equal(imageDataCreates, 2);

      const l1 = ensureStaticLayer(null, 400, 300, 2);
      assert.ok(l1);
      assert.equal(l1.pxW, 800);
      assert.equal(l1.pxH, 600);
      const l2 = ensureStaticLayer(l1, 400, 300, 2);
      assert.equal(l2, l1, 'matching static layer dimensions must reuse');
      assert.equal(canvasCreates, 2);

      const l3 = ensureStaticLayer(l2, 500, 300, 2);
      assert.ok(l3);
      assert.equal(l3.pxW, 1000);
      assert.equal(l3.canvas, l1.canvas);
      assert.equal(canvasCreates, 2);
    } finally {
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });

  it('createCachedThemePalette caches reads and invalidates on theme/cvd/revision changes', () => {
    let reads = 0;
    const cached = createCachedThemePalette((isLight, cvd) => {
      reads++;
      return { isLight, cvd, readNum: reads };
    });

    const p1 = cached.get(false, false);
    const p2 = cached.get(false, false);
    assert.equal(p1, p2);
    assert.equal(reads, 1);

    const p3 = cached.get(true, false);
    assert.notEqual(p3, p1);
    assert.equal(reads, 2);

    const p4 = cached.get(true, true);
    assert.notEqual(p4, p3);
    assert.equal(reads, 3);

    bumpThemePaletteRevision();
    const p5 = cached.get(true, true);
    assert.notEqual(p5, p4);
    assert.equal(reads, 4);

    cached.invalidate();
    const p6 = cached.get(true, true);
    assert.notEqual(p6, p5);
    assert.equal(reads, 5);
  });
});
