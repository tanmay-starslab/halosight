import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  evalStretchValue,
  Observatory2DInspector,
  prepareStretchContext,
} from "../components/Observatory2DInspector";
import { FitsWorkspace } from "../components/FitsWorkspace";
import { withDom } from "../test/domHarness";

function ramp(n: number, lo: number, hi: number): number[] {
  return Array.from({ length: n }, (_, i) => lo + ((hi - lo) * i) / (n - 1));
}

describe("DS9 frame match: prepareStretchContext locked limits (#1403)", () => {
  it("uses the locked limits verbatim and skips per-frame zscale", () => {
    const frameB = ramp(400, 0, 50);
    const ctx = prepareStretchContext(
      frameB,
      0,
      50,
      "zscale",
      false,
      false,
      1,
      0.5,
      [10, 200],
    );
    assert.equal(ctx.lo, 10);
    assert.equal(ctx.hi, 200);
    const own = prepareStretchContext(
      frameB,
      0,
      50,
      "zscale",
      false,
      false,
      1,
      0.5,
    );
    assert.ok(
      own.hi <= 50,
      "unlocked zscale stays within the frame data range",
    );
  });

  it("maps the same pixel value to the same display level in both frames", () => {
    const frameA = ramp(400, 0, 100);
    const frameB = ramp(400, 0, 25);
    const ctxA = prepareStretchContext(
      frameA,
      0,
      100,
      "linear",
      false,
      false,
      1,
      0.5,
    );
    const locked: [number, number] = [ctxA.lo, ctxA.hi];
    const ctxB = prepareStretchContext(
      frameB,
      0,
      25,
      "linear",
      false,
      false,
      1,
      0.5,
      locked,
    );
    assert.equal(evalStretchValue(ctxB, 20), evalStretchValue(ctxA, 20));
    const ctxBOwn = prepareStretchContext(
      frameB,
      0,
      25,
      "linear",
      false,
      false,
      1,
      0.5,
    );
    assert.notEqual(evalStretchValue(ctxBOwn, 20), evalStretchValue(ctxA, 20));
  });

  it("bins hist_eq over the locked range", () => {
    const frameB = ramp(400, 0, 10);
    const ctx = prepareStretchContext(
      frameB,
      0,
      10,
      "hist_eq",
      false,
      false,
      1,
      0.5,
      [0, 100],
    );
    assert.equal(ctx.hi, 100);
    assert.ok(ctx.histCdf);
    // All frame B pixels sit in the bottom tenth of the locked range, so the CDF saturates there.
    assert.equal(ctx.histCdf[ctx.histCdf.length - 1], 1);
    assert.equal(ctx.histCdf[Math.floor(ctx.histCdf.length * 0.11)], 1);
  });

  it("ignores invalid locked limits", () => {
    const v = ramp(100, 0, 1);
    for (const bad of [
      [5, 5],
      [5, 1],
      [Number.NaN, 1],
      [0, Infinity],
    ] as [number, number][]) {
      const ctx = prepareStretchContext(
        v,
        0,
        1,
        "linear",
        false,
        false,
        1,
        0.5,
        bad,
      );
      assert.equal(ctx.lo, 0);
      assert.equal(ctx.hi, 1);
    }
  });
});

describe("DS9 frame match: inspector toggle and FitsWorkspace wiring (#1403)", () => {
  it("toggles match state and redraws unless silent", () => {
    const inspector = Object.create(
      Observatory2DInspector.prototype,
    ) as Observatory2DInspector;
    const internals = inspector as unknown as Record<string, unknown>;
    let redraws = 0;
    internals.opts = { onRedraw: () => redraws++ };
    internals.matchFrameScale = true;
    assert.equal(inspector.isFrameScaleMatched(), true);
    inspector.setFrameScaleMatched(false);
    assert.equal(inspector.isFrameScaleMatched(), false);
    assert.equal(redraws, 1);
    inspector.setFrameScaleMatched(false);
    assert.equal(redraws, 1, "no redraw when state is unchanged");
    inspector.setFrameScaleMatched(true, true);
    assert.equal(inspector.isFrameScaleMatched(), true);
    assert.equal(redraws, 1, "silent update does not redraw");
  });

  it("gives blink frame B the frame A limits only while blinking with match on", () => {
    const ws = Object.create(FitsWorkspace.prototype) as FitsWorkspace;
    const internals = ws as unknown as Record<string, unknown>;
    const mk = (lo: number, hi: number) => ({
      width: 20,
      height: 20,
      values: ramp(400, lo, hi),
    });
    const frameA = mk(0, 100);
    const frameB = mk(0, 25);
    const state = { blinking: true, matched: true };
    internals.inspector = {
      isBlinking: () => state.blinking,
      isFrameScaleMatched: () => state.matched,
      getStretchCacheKey: () => "linear|1.00|0.50",
      getStretch: () => "linear",
      getContrast: () => 1,
      getBias: () => 0.5,
    };
    internals.currentMap = frameA;
    internals.frameALimits = null;
    const limits = (d: unknown) =>
      (
        internals.getBlinkMatchedLimits as (
          d: unknown,
        ) => [number, number] | null
      ).call(ws, d);

    assert.deepEqual(limits(frameB), [0, 100]);
    assert.equal(limits(frameA), null, "frame A keeps its own limits");
    state.matched = false;
    assert.equal(limits(frameB), null);
    state.matched = true;
    state.blinking = false;
    assert.equal(limits(frameB), null);
  });

  it("exposes the Match control with data-tooltip and aria-pressed", async () => {
    await withDom(async ({ document }) => {
      const map = {
        values: new Float32Array(16).fill(1),
        width: 4,
        height: 4,
        label: "HI Column",
        unit: "cm^-2",
        halfExtentKpc: 50,
        redshift: 0.05,
        distanceMpc: 200,
        yUp: false,
      };
      const inspector = new Observatory2DInspector({
        scopeId: "ds9-match",
        getActiveMap: () => map,
        onRedraw: () => {},
        isHostOpen: () => true,
      });
      document.body.appendChild(inspector.toolbarEl);
      try {
        const btn = inspector.toolbarEl.querySelector("[data-obs2d-blink-match]")!;
        assert.ok(btn, "Match button is mounted");
        assert.ok((btn.getAttribute("data-tooltip") ?? "").trim() !== "", "Match button uses the data-tooltip system");
        assert.ok(btn.hasAttribute("aria-pressed"), "Match button exposes aria-pressed");
        assert.equal(btn.hasAttribute("title"), false);
      } finally {
        inspector.destroy();
      }
    });
  });
});
