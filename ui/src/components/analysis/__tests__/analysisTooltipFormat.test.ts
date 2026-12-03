import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeTooltipMaxWidth,
  formatAzimuthalBinTooltip,
  formatAzimuthalPolarTooltip,
  formatAzimuthalZoneTag,
  formatCoveringFractionBinTooltip,
  formatIonIonHoverTooltip,
  formatPhaseParcelTooltip,
  formatRadialPointTooltip,
} from '../analysisTooltipFormat';
import type { AzimuthalBin } from '../../../api/client';
import type { PhaseParcelPoint, RadialSightlinePoint } from '../../../types';
import type { CloudyIonRatioBand, CoveringFractionBin, IonIonPoint } from '../analysisTypes';

function makeRadialPoint(overrides: Partial<RadialSightlinePoint> = {}): RadialSightlinePoint {
  return {
    id: 'ray_012',
    index: 11,
    bPhys: 42.5,
    bKpc: 42.5,
    azimuthDeg: 74.6,
    inclinationDeg: 60,
    orientation: 'edge-on',
    logN: 14.32,
    isActive: false,
    isStarred: false,
    isEstimated: false,
    nComp: 2,
    ...overrides,
  };
}

describe('analysisTooltipFormat', () => {
  it('formatAzimuthalZoneTag classifies disk, intermediate, and outflow angles', () => {
    assert.equal(formatAzimuthalZoneTag(15), 'Major (Disk)');
    assert.equal(formatAzimuthalZoneTag(30), 'Major (Disk)');
    assert.equal(formatAzimuthalZoneTag(45), 'Intermediate');
    assert.equal(formatAzimuthalZoneTag(60), 'Minor (Outflow)');
    assert.equal(formatAzimuthalZoneTag(82), 'Minor (Outflow)');
  });

  it('formatAzimuthalPolarTooltip formats hover and click-confirmation tooltips', () => {
    const pt = makeRadialPoint();
    const hover = formatAzimuthalPolarTooltip({
      pt,
      phiDeg: 74.6,
      unit: 'kpc',
      selectedIon: 'OVI',
    });
    assert.match(hover, /^Ray #12 \(ray_012\)/);
    assert.match(hover, /Minor \(Outflow\)/);
    assert.match(hover, /log₁₀ N\(OVI\) = 14\.32/);
    assert.match(hover, /Click to jump$/);

    const clicked = formatAzimuthalPolarTooltip({
      pt: makeRadialPoint({ index: -1 }),
      phiDeg: 20,
      unit: 'kpc',
      selectedIon: 'HI',
      isClickConfirmation: true,
    });
    assert.match(clicked, /^Custom Ray \(ray_012\)/);
    assert.doesNotMatch(clicked, /Major \(Disk\)/);
    assert.match(clicked, /ACTIVE$/);
  });

  it('formatAzimuthalBinTooltip handles populated and empty bins', () => {
    const populated: AzimuthalBin = {
      phi_lo: 0,
      phi_hi: 15,
      n_rays: 10,
      n_detected: 7,
      median_log_n: 14.5,
      p25_log_n: 14.1,
      p75_log_n: 14.9,
      fc: 0.7,
      fc_lo68: 0.54,
      fc_hi68: 0.83,
    };
    const txt = formatAzimuthalBinTooltip(populated);
    assert.match(txt, /Φ ∈ \[0°, 15°\]  \|  10 rays/);
    assert.match(txt, /Med log N = 14\.50 \[14\.10, 14\.90\]/);
    assert.match(txt, /f_c = 0\.70 \(\+0\.13\/−0\.16\)  \(7\/10\)/);

    const empty: AzimuthalBin = {
      phi_lo: 75,
      phi_hi: 90,
      n_rays: 0,
      n_detected: 0,
      median_log_n: null,
      p25_log_n: null,
      p75_log_n: null,
      fc: 0,
      fc_lo68: 0,
      fc_hi68: 0,
    };
    const emptyTxt = formatAzimuthalBinTooltip(empty);
    assert.match(emptyTxt, /No sightlines in bin/);
    assert.match(emptyTxt, /f_c = —/);
  });

  it('formatCoveringFractionBinTooltip formats annulus range, Wilson error bars, and threshold', () => {
    const bin: CoveringFractionBin = {
      binIndex: 1,
      bLo: 20,
      bHi: 60,
      bMid: 40,
      bMedian: 40,
      k: 8,
      n: 10,
      fc: 0.8,
      lo: 0.65,
      hi: 0.91,
    };
    const txt = formatCoveringFractionBinTooltip({
      binIndex: 1,
      bin,
      unit: 'kpc',
      fcThreshold: 14.0,
    });
    assert.match(txt, /^Annulus #2/);
    assert.match(txt, /f_c = 0\.80 \(\+0\.11\/−0\.15\)/);
    assert.match(txt, /\(8\/10 > 10\^14\.0\)$/);
  });

  it('formatIonIonHoverTooltip includes CLOUDY regime tag on hover and omits it on click confirmation', () => {
    const item: IonIonPoint = {
      pt: makeRadialPoint(),
      logNX: 13.8,
      logNY: 14.3,
      logRatio: 0.5,
      isEstimatedX: false,
      isEstimatedY: false,
    };
    const band = {
      ionNum: 'OVI',
      ionDen: 'CIV',
      z: 0,
      model: 'c17-fg11',
      logZSunAssumed: -0.5,
      cieRatioMin: 0.2,
      cieRatioMax: 0.8,
      cieRatioPeak: 0.5,
      ciePeakLogT: 5.5,
      pieRatioMin: -0.5,
      pieRatioMax: 0.1,
      pieRatioPeak: -0.2,
      piePeakLogNh: -4.2,
    } as unknown as CloudyIonRatioBand;

    const hover = formatIonIonHoverTooltip({
      item,
      unit: 'kpc',
      selectedIonX: 'CIV',
      selectedIonY: 'OVI',
      showCloudyRatio: true,
      activeCloudyRatio: band,
    });
    assert.match(hover, /log\(Y\/X\) = \+0\.50  \|  CLOUDY CIE  \|  Click to jump$/);

    const clicked = formatIonIonHoverTooltip({
      item,
      unit: 'kpc',
      selectedIonX: 'CIV',
      selectedIonY: 'OVI',
      showCloudyRatio: true,
      activeCloudyRatio: band,
      isClickConfirmation: true,
    });
    assert.doesNotMatch(clicked, /CLOUDY/);
    assert.match(clicked, /ACTIVE$/);
  });

  it('formatRadialPointTooltip handles active, inactive, and click-confirmation states', () => {
    const inactive = formatRadialPointTooltip({
      pt: makeRadialPoint({ isActive: false }),
      unit: 'kpc',
      selectedIon: 'MgII',
    });
    assert.match(inactive, /log₁₀ N\(MgII\) = 14\.32  \|  Click to jump$/);

    const clicked = formatRadialPointTooltip({
      pt: makeRadialPoint({ isActive: false }),
      unit: 'kpc',
      selectedIon: 'MgII',
      isClickConfirmation: true,
    });
    assert.match(clicked, /ACTIVE$/);
  });

  it('formatPhaseParcelTooltip formats phase mode, metallicity mode, and CLOUDY f_ion details', () => {
    const parcel: PhaseParcelPoint = {
      logNh: -3.25,
      logT: 5.4,
      logZ: -0.45,
      dlKpc: 1.5,
      vLosKms: 62.4,
      weight: 0.5,
      ionTag: 'OVI',
    };

    const phaseTxt = formatPhaseParcelTooltip({
      parcel,
      phaseColorMode: 'phase',
      activeCloudySlice: null,
    });
    assert.match(phaseTxt, /^OVI  \|  log nH = -3\.25  \|  log T = 5\.40\n/);
    assert.match(phaseTxt, /log P\/k = 2\.2  \|  v_LOS = \+62 km\/s$/);

    const metalTxt = formatPhaseParcelTooltip({
      parcel: { ...parcel, ionTag: undefined, logZ: 0.15, vLosKms: -18.2 },
      phaseColorMode: 'metallicity',
      activeCloudySlice: null,
    });
    assert.match(metalTxt, /^log nH = -3\.25/);
    assert.match(metalTxt, /log Z\/Z☉ = \+0\.15/);
    assert.match(metalTxt, /v_LOS = -18 km\/s$/);
  });

  it('computeTooltipMaxWidth clamps between 140px and 320px or returns empty string', () => {
    assert.equal(computeTooltipMaxWidth(undefined), '');
    assert.equal(computeTooltipMaxWidth({ x: 0, y: 0, w: 100, h: 100 }), '140px');
    assert.equal(computeTooltipMaxWidth({ x: 0, y: 0, w: 250, h: 100 }), '234px');
    assert.equal(computeTooltipMaxWidth({ x: 0, y: 0, w: 500, h: 100 }), '320px');
  });
});
