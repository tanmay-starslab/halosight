import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ObsScreenHit } from '../../ObsOverlayPicker';
import {
  findNearestAzBinIndex,
  findNearestFcBinIndex,
  findNearestLosSampleIndex,
  findNearestObsScreenHit,
  findNearestPhasePoint,
  findNearestScreenPoint,
  isPointInRect,
} from '../analysisHitTest';

describe('analysisHitTest', () => {
  const rect = { x: 50, y: 20, w: 200, h: 100 };

  it('checks point-in-rect with and without padding', () => {
    assert.equal(isPointInRect(50, 20, rect), true);
    assert.equal(isPointInRect(45, 20, rect, 0), false);
    assert.equal(isPointInRect(45, 20, rect, 6), true);
  });

  it('finds nearest 2D screen point within radius and optional rect', () => {
    const pts = [
      { sx: 80, sy: 60 },
      { sx: 110, sy: 60 },
      { sx: 105, sy: 62 },
    ];
    assert.equal(findNearestScreenPoint(pts, 106, 61, 14, rect, 10), 2);
    assert.equal(findNearestScreenPoint(pts, 200, 100, 14, rect, 10), null);
    assert.equal(findNearestScreenPoint(pts, 10, 10, 100, rect, 10), null);
  });

  it('biases phase-diagram hit testing toward Voigt component anchors', () => {
    const pts = [
      { sx: 100, sy: 50, parcel: { isComponent: false } },
      { sx: 104, sy: 50, parcel: { isComponent: true } },
    ];
    assert.equal(findNearestPhasePoint(pts, 101.8, 50, 12, rect), 1);
    assert.equal(findNearestPhasePoint(pts, 10, 10, 12, rect), null);
  });

  it('finds azimuthal bin index across top and bottom stacked panels', () => {
    const topRect = { x: 50, y: 20, w: 180, h: 60 };
    const botRect = { x: 50, y: 100, w: 180, h: 60 };
    const bins = [
      { sxLo: 50, sxHi: 110 },
      { sxLo: 110, sxHi: 170 },
      { sxLo: 170, sxHi: 230 },
    ];
    assert.equal(findNearestAzBinIndex(bins, topRect, botRect, 125, 45), 1);
    assert.equal(findNearestAzBinIndex(bins, topRect, botRect, 200, 130), 2);
    assert.equal(findNearestAzBinIndex(bins, topRect, botRect, 125, 90), null);
  });

  it('finds covering fraction bin index directly or by midpoint fallback', () => {
    const bins = [
      { sxLo: 60, sxHi: 90, sxMid: 75 },
      { sxLo: 130, sxHi: 160, sxMid: 145 },
    ];
    assert.equal(findNearestFcBinIndex(bins, rect, 75, 50), 0);
    assert.equal(findNearestFcBinIndex(bins, rect, 105, 50), null);
    assert.equal(findNearestFcBinIndex(bins, rect, 98, 50), 0);
  });

  it('finds nearest 1D LOS sample along X axis inside rect', () => {
    const samples = [{ sx: 60 }, { sx: 100 }, { sx: 180 }];
    assert.equal(findNearestLosSampleIndex(samples, rect, 112, 50), 1);
    assert.equal(findNearestLosSampleIndex([], rect, 112, 50), null);
    assert.equal(findNearestLosSampleIndex(samples, rect, 20, 50), null);
  });

  it('finds nearest observational survey hit strictly within maxDistPx', () => {
    const hits = [
      { sx: 100, sy: 100 } as ObsScreenHit,
      { sx: 108, sy: 100 } as ObsScreenHit,
    ];
    assert.equal(findNearestObsScreenHit(hits, 107, 100, 12), hits[1]);
    assert.equal(findNearestObsScreenHit(hits, 100, 112, 12), null);
  });
});
