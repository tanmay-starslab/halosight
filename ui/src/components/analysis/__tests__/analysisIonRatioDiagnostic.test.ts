import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CLOUDY_MODEL_SPECS,
  classifyIonRatioCloudyRegime,
  computeActiveIonTagRect,
  computeCloudyRatioBadgeLayout,
  computeIonIonAxisBounds,
  computeIonIonDotRadius,
  computeIonRatioGuideLines,
  isRatioLabelCollidingWithBadge,
  normalizeCloudyModelId,
  resolveActiveCloudyRatioBand,
} from '../analysisIonRatioDiagnostic';
import type { CloudyIonRatioBand, IonIonPoint, PlotRect } from '../analysisTypes';

function makeIonIonPoint(
  logNX: number,
  logNY: number,
  bPhys = 50,
  isActive = false,
): IonIonPoint {
  return {
    pt: {
      id: 'ray_1',
      index: 0,
      bPhys,
      bKpc: bPhys,
      azimuthDeg: 30,
      inclinationDeg: 60,
      orientation: 'edge-on',
      logN: logNY,
      isActive,
      isStarred: false,
      isEstimated: false,
      nComp: 1,
    },
    logNX,
    logNY,
    logRatio: logNY - logNX,
    isEstimatedX: false,
    isEstimatedY: false,
  };
}

function makeRatioBand(overrides: Partial<CloudyIonRatioBand> = {}): CloudyIonRatioBand {
  return {
    ionNum: 'OVI',
    ionDen: 'CIV',
    z: 0.0,
    zSolar: 0.3,
    model: 'c17-fg11',
    cieRatioMin: 0.2,
    cieRatioMax: 0.9,
    cieRatioPeak: 0.55,
    pieRatioMin: -0.6,
    pieRatioMax: 0.3,
    pieRatioPeak: -0.15,
    logZSunAssumed: -0.5,
    ciePeakLogT: 5.5,
    piePeakLogNh: -4.2,
    ...overrides,
  } as unknown as CloudyIonRatioBand;
}

describe('analysisIonRatioDiagnostic', () => {
  it('normalizeCloudyModelId normalizes c23/fg20 aliases and defaults to c17-fg11', () => {
    assert.equal(normalizeCloudyModelId('c23-fg20'), 'c23-fg20');
    assert.equal(normalizeCloudyModelId('C23.01'), 'c23-fg20');
    assert.equal(normalizeCloudyModelId('fg20'), 'c23-fg20');
    assert.equal(normalizeCloudyModelId('c17-fg11'), 'c17-fg11');
    assert.equal(normalizeCloudyModelId(undefined), 'c17-fg11');
    assert.equal(CLOUDY_MODEL_SPECS['c17-fg11'].id, 'c17-fg11');
    assert.equal(CLOUDY_MODEL_SPECS['c23-fg20'].id, 'c23-fg20');
  });

  it('computeIonIonAxisBounds enforces minimum 2.5-dex span and handles empty points', () => {
    const empty = computeIonIonAxisBounds([], 200);
    assert.ok(empty.xMin <= 12 && empty.xMax >= 18);
    assert.ok(empty.yMin <= 12 && empty.yMax >= 16);
    assert.equal(empty.bMin, 0);
    assert.equal(empty.bMax, 200);

    const tight = computeIonIonAxisBounds([makeIonIonPoint(14.1, 13.8, 250)], 200);
    assert.ok(tight.xMax - tight.xMin >= 2.5);
    assert.ok(tight.yMax - tight.yMin >= 2.5);
    assert.equal(tight.bMax, 250);
  });

  it('computeIonRatioGuideLines produces clipped diagonal segments and labels', () => {
    const plot: PlotRect = { x: 60, y: 30, w: 300, h: 200 };
    const mapX = (v: number) => plot.x + ((v - 12) / 6) * plot.w;
    const mapY = (v: number) => plot.y + (1 - (v - 12) / 4) * plot.h;

    const segs = computeIonRatioGuideLines(12, 18, 12, 16, plot, mapX, mapY);
    assert.ok(segs.length > 0);
    const unity = segs.find((s) => s.decadeOffset === 0);
    assert.ok(unity);
    assert.equal(unity.isUnity, true);
    assert.equal(unity.isPrimary, true);
    assert.equal(unity.xStart, 12);
    assert.equal(unity.yStart, 12);
    assert.equal(unity.xEnd, 16);
    assert.equal(unity.yEnd, 16);
    assert.ok(unity.label !== null);
  });

  it('resolveActiveCloudyRatioBand checks toggle, distinct ions, and matching numerator/denominator', () => {
    const band = makeRatioBand();
    assert.equal(resolveActiveCloudyRatioBand(false, 'OVI', 'CIV', band), null);
    assert.equal(resolveActiveCloudyRatioBand(true, 'OVI', 'OVI', band), null);
    assert.equal(resolveActiveCloudyRatioBand(true, 'CIV', 'OVI', band), null);
    assert.equal(resolveActiveCloudyRatioBand(true, 'OVI', 'CIV', band), band);
  });

  it('classifyIonRatioCloudyRegime classifies CIE, PIE, CIE/PIE overlap, and outside', () => {
    const band = makeRatioBand();
    assert.equal(classifyIonRatioCloudyRegime(0.25, band, true), 'CIE/PIE');
    assert.equal(classifyIonRatioCloudyRegime(0.7, band, true), 'CIE');
    assert.equal(classifyIonRatioCloudyRegime(-0.2, band, true), 'PIE');
    assert.equal(classifyIonRatioCloudyRegime(-1.5, band, true), null);
    assert.equal(classifyIonRatioCloudyRegime(0.25, band, false), null);
  });

  it('computeIonIonDotRadius scales down with denser point counts', () => {
    assert.equal(computeIonIonDotRadius(40), 3.9);
    assert.equal(computeIonIonDotRadius(120), 3.3);
    assert.equal(computeIonIonDotRadius(300), 2.7);
  });

  it('computeActiveIonTagRect formats signed log ratio and flips left near right edge', () => {
    const plot: PlotRect = { x: 50, y: 20, w: 200, h: 150 };
    const leftSide = computeActiveIonTagRect(100, 80, 0.42, plot, (t) => t.length * 7);
    assert.equal(leftSide.tag, 'log Y/X +0.42');
    assert.equal(leftSide.rect.x, 110);

    const rightEdge = computeActiveIonTagRect(240, 80, -0.35, plot, (t) => t.length * 7);
    assert.equal(rightEdge.tag, 'log Y/X -0.35');
    assert.ok(rightEdge.rect.x < 240);
  });

  it('computeCloudyRatioBadgeLayout avoids crowded corners and switches to compact single-row on short plots', () => {
    const band = makeRatioBand();
    const plot: PlotRect = { x: 60, y: 30, w: 360, h: 200 };
    // Crowd top-left corner so bottom-right wins
    const crowdedTopLeft = Array.from({ length: 12 }, (_, idx) => ({
      item: makeIonIonPoint(13, 15, 30, idx === 0),
      sx: 80 + idx * 4,
      sy: 45,
    }));

    const layout = computeCloudyRatioBadgeLayout({
      cloudyRatio: band,
      selectedCloudyModel: 'c17-fg11',
      plot,
      screenPts: crowdedTopLeft,
      activeTagRect: null,
      showFcThreshLine: false,
      fcThreshY: 0,
      isExport: true,
      measureHeaderWidth: (t) => t.length * 6.5,
      measureRow2TextWidth: (t) => t.length * 6.5,
    });
    assert.ok(layout !== null);
    assert.equal(layout.compactSingleRow, false);
    assert.ok(layout.rect.y > plot.y + plot.h / 2);

    const shortPlot: PlotRect = { x: 60, y: 30, w: 320, h: 90 };
    const compact = computeCloudyRatioBadgeLayout({
      cloudyRatio: band,
      selectedCloudyModel: 'c23-fg20',
      plot: shortPlot,
      screenPts: [],
      activeTagRect: null,
      showFcThreshLine: false,
      fcThreshY: 0,
      isExport: true,
      measureHeaderWidth: (t) => t.length * 6.5,
      measureRow2TextWidth: (t) => t.length * 6.5,
    });
    assert.ok(compact !== null);
    assert.equal(compact.compactSingleRow, true);
    assert.equal(compact.rect.h, 22);

    // Too small returns null
    assert.equal(
      computeCloudyRatioBadgeLayout({
        cloudyRatio: band,
        selectedCloudyModel: 'c17-fg11',
        plot: { x: 0, y: 0, w: 120, h: 60 },
        screenPts: [],
        activeTagRect: null,
        showFcThreshLine: false,
        fcThreshY: 0,
        isExport: false,
        measureHeaderWidth: () => 50,
        measureRow2TextWidth: () => 50,
      }),
      null,
    );
  });

  it('isRatioLabelCollidingWithBadge detects overlap with padding', () => {
    const badge: PlotRect = { x: 100, y: 50, w: 120, h: 36 };
    assert.equal(isRatioLabelCollidingWithBadge({ x: 90, y: 60 }, badge), true);
    assert.equal(isRatioLabelCollidingWithBadge({ x: 50, y: 60 }, badge), false);
    assert.equal(isRatioLabelCollidingWithBadge({ x: 150, y: 120 }, badge), false);
  });
});
