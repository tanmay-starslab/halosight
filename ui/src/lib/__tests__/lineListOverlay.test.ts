import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  C_KMS,
  LINE_LIST_PRESETS,
  effectiveLineRedshift,
  formatDeltaVelocityKms,
  formatRedshiftReadout,
  getLineListPreset,
  layoutLineTickLabels,
  observedLineWavelengthA,
  projectLineVelocityKms,
  projectPresetLinesInWindow,
  recommendedPresetForBand,
  relativisticDopplerFactor,
  resolveLineOverlayAnchorRedshift,
  snapBackAccumulateRedshift,
  velocityOffsetFromRedshiftKms,
} from '../lineListOverlay';

describe('lineListOverlay curated vacuum catalogs', () => {
  it('provides all four presets with exact Morton (2003) / Verner+96 vacuum wavelengths', () => {
    const ids = LINE_LIST_PRESETS.map((p) => p.id);
    assert.deepEqual(ids, ['cgm-uv', 'optical-nebular', 'mw-foreground', 'xray-xrism']);

    const cgm = getLineListPreset('cgm-uv');
    const byId = Object.fromEntries(cgm.lines.map((l) => [l.id, l.lambda0A]));
    assert.equal(byId.HI_1216, 1215.6701);
    assert.equal(byId.HI_1026, 1025.7223);
    assert.equal(byId.HI_973, 972.5368);
    assert.equal(byId.OVI_1032, 1031.9261);
    assert.equal(byId.OVI_1038, 1037.6167);
    assert.equal(byId.CII_1036, 1036.3367);
    assert.equal(byId.CII_1335, 1334.5323);
    assert.equal(byId.CIV_1548, 1548.204);
    assert.equal(byId.CIV_1551, 1550.781);
    assert.equal(byId.SiII_1260, 1260.4221);
    assert.equal(byId.SiII_1527, 1526.707);
    assert.equal(byId.SiIII_1206, 1206.5);
    assert.equal(byId.SiIV_1394, 1393.7602);
    assert.equal(byId.SiIV_1403, 1402.7729);
    assert.equal(byId.NV_1239, 1238.821);
    assert.equal(byId.NV_1243, 1242.804);
    assert.equal(byId.MgII_2796, 2796.3543);
    assert.equal(byId.MgII_2804, 2803.5315);
    assert.equal(byId.NeVIII_770, 770.409);
    assert.equal(byId.NeVIII_780, 780.324);
    assert.equal(byId.MgX_610, 609.793);
    assert.equal(byId.MgX_625, 624.941);

    const mgx610 = cgm.lines.find((l) => l.id === 'MgX_610');
    const mgx625 = cgm.lines.find((l) => l.id === 'MgX_625');
    assert.equal(mgx610?.fOsc, 0.0842);
    assert.equal(mgx625?.fOsc, 0.041);

    const opt = getLineListPreset('optical-nebular');
    const optIds = new Set(opt.lines.map((l) => l.id));
    assert.ok(optIds.has('OII_3727') && optIds.has('Hbeta_4863') && optIds.has('OIII_5008'));
    assert.ok(optIds.has('Halpha_6565') && optIds.has('NII_6585') && optIds.has('SII_6718'));

    const mw = getLineListPreset('mw-foreground');
    assert.equal(mw.defaultAnchor, 'mw');
    const mwIds = new Set(mw.lines.map((l) => l.id));
    assert.ok(mwIds.has('MW_CaII_K') && mwIds.has('MW_CaII_H'));
    assert.ok(mwIds.has('MW_NaI_D2') && mwIds.has('MW_NaI_D1'));
    assert.ok(mwIds.has('MW_MgII_2796') && mwIds.has('MW_CII_1335') && mwIds.has('MW_SiII_1260'));
  });

  it('contains zero middle-dot or bullet separators across all catalog strings and formatters', () => {
    const forbidden = /[\u00b7\u2022]/;
    for (const preset of LINE_LIST_PRESETS) {
      assert.ok(!forbidden.test(preset.label), `preset.label: ${preset.label}`);
      assert.ok(!forbidden.test(preset.shortLabel), `preset.shortLabel: ${preset.shortLabel}`);
      assert.ok(!forbidden.test(preset.reference), `preset.reference: ${preset.reference}`);
      for (const line of preset.lines) {
        assert.ok(!forbidden.test(line.label), `line.label: ${line.label}`);
        assert.ok(!forbidden.test(line.shortLabel), `line.shortLabel: ${line.shortLabel}`);
        assert.ok(!forbidden.test(line.species), `line.species: ${line.species}`);
      }
    }
    assert.ok(!forbidden.test(formatDeltaVelocityKms(125.4)));
    assert.ok(!forbidden.test(formatDeltaVelocityKms(-18.2)));
    assert.ok(!forbidden.test(formatDeltaVelocityKms(0)));
    assert.ok(!forbidden.test(formatRedshiftReadout(0.2145)));
  });

  it('recommends X-ray preset for X-ray ions and CGM UV for UV/EUV ions including Mg X 610', () => {
    assert.equal(recommendedPresetForBand('X-ray'), 'xray-xrism');
    assert.equal(recommendedPresetForBand('UV'), 'cgm-uv');
    const euvPreset = recommendedPresetForBand('EUV');
    assert.equal(euvPreset, 'cgm-uv');

    // Verify MgX_610 (609.79 A in IONS_16) is matched as active ion in the EUV recommended preset
    const ticks = projectPresetLinesInWindow(euvPreset, {
      activeIonLambda0A: 609.79,
      zSys: 0.25,
      zList: 0.25,
      dvKms: 0,
      vMin: -500,
      vMax: 500,
    });
    const mgxTick = ticks.find((t) => t.entry.id === 'MgX_610');
    assert.ok(mgxTick, 'Mg X 610 must appear in the EUV recommended cgm-uv preset');
    assert.equal(mgxTick.isActiveIonMatch, true);
    assert.ok(Math.abs(mgxTick.vRelKms) < 2.0, `expected near 0 km/s, got ${mgxTick.vRelKms}`);
  });
});

describe('lineListOverlay anchor redshift resolution', () => {
  it('anchors custom z at 0 km/s and snaps reset back to custom z instead of host z', () => {
    const hostZ = 0.2;
    const customZ = 0.5;

    assert.equal(resolveLineOverlayAnchorRedshift('host', hostZ, customZ), hostZ);
    assert.equal(resolveLineOverlayAnchorRedshift('mw', hostZ, customZ), 0);
    assert.equal(resolveLineOverlayAnchorRedshift('custom', hostZ, customZ), customZ);

    // Entering custom z = 0.5 on a z = 0.2 host starts at Δv = 0 km/s
    const anchorZ = resolveLineOverlayAnchorRedshift('custom', hostZ, customZ);
    assert.equal(formatDeltaVelocityKms(velocityOffsetFromRedshiftKms(customZ, anchorZ)), '0 km/s');

    // Scrubbing +150 km/s shifts zList relative to custom anchor
    const scrubbedZ = snapBackAccumulateRedshift(customZ, 150);
    const dvAfterScrub = velocityOffsetFromRedshiftKms(scrubbedZ, anchorZ);
    assert.ok(Math.abs(dvAfterScrub - 150) < 1e-6, `expected +150 km/s, got ${dvAfterScrub}`);

    // Resetting snaps back to anchorZ = customZ (0.5), not hostZ (0.2)
    const resetZ = resolveLineOverlayAnchorRedshift('custom', hostZ, customZ);
    assert.equal(resetZ, customZ);
    assert.equal(formatDeltaVelocityKms(velocityOffsetFromRedshiftKms(resetZ, anchorZ)), '0 km/s');
  });
});

describe('lineListOverlay relativistic Doppler & velocity projection math', () => {
  it('matches exact velocity offsets at z_list = z_sys near O VI 1031.93', () => {
    const lamOvi1032 = 1031.9261;
    const lamOvi1038 = 1037.6167;
    const lamCii1036 = 1036.3367;
    const lamLyb = 1025.7223;

    for (const zSys of [0, 0.25, 1.5]) {
      const vSelf = projectLineVelocityKms(lamOvi1032, zSys, lamOvi1032, zSys, 0);
      assert.ok(Math.abs(vSelf) < 1e-9, `expected 0 km/s, got ${vSelf}`);

      const vOvi1038 = projectLineVelocityKms(lamOvi1038, zSys, lamOvi1032, zSys, 0);
      assert.ok(Math.abs(vOvi1038 - 1653.2) < 1.0, `O VI 1038 offset = ${vOvi1038}`);

      const vCii1036 = projectLineVelocityKms(lamCii1036, zSys, lamOvi1032, zSys, 0);
      assert.ok(Math.abs(vCii1036 - 1281.36) < 0.5, `C II 1036 offset = ${vCii1036}`);

      const vLyb = projectLineVelocityKms(lamLyb, zSys, lamOvi1032, zSys, 0);
      assert.ok(Math.abs(vLyb - (-1802.27)) < 1.0, `Lybeta offset = ${vLyb}`);
    }
  });

  it('projects Milky Way z = 0 foreground lines accurately when z_sys > 0', () => {
    // At z_sys = 0.03681, H I Ly-alpha (1215.6701 A) is observed at 1260.419 A,
    // right on top of Milky Way Si II 1260.4221 A (z_list = 0)!
    const lamLya = 1215.6701;
    const lamSiII = 1260.4221;
    const zSys = lamSiII / lamLya - 1; // ~0.0368126

    const ticks = projectPresetLinesInWindow('mw-foreground', {
      activeIonLambda0A: lamLya,
      zSys,
      zList: 0,
      dvKms: 0,
      vMin: -400,
      vMax: 400,
    });

    const siiiTick = ticks.find((t) => t.entry.id === 'MW_SiII_1260');
    assert.ok(siiiTick, 'MW Si II 1260 should fall inside H I Lya window at z_sys = 0.0368');
    assert.ok(Math.abs(siiiTick.vRelKms) < 0.1, `expected ~0 km/s, got ${siiiTick.vRelKms}`);
    // S II 1259.5180 is ~215 km/s blueward of Si II 1260.4221
    const siiTick = ticks.find((t) => t.entry.id === 'MW_SII_1260');
    assert.ok(siiTick, 'MW S II 1260 should also fall inside [-400, +400] km/s');
    assert.ok(siiTick.vRelKms < -200 && siiTick.vRelKms > -230);
  });

  it('applies exact relativistic Doppler formula lambda_obs = lambda_0 * (1 + z) * sqrt((1+beta)/(1-beta))', () => {
    const dv = 3000; // km/s (beta ~ 0.01)
    const beta = dv / C_KMS;
    const expectedFactor = Math.sqrt((1 + beta) / (1 - beta));
    assert.ok(Math.abs(relativisticDopplerFactor(dv) - expectedFactor) < 1e-12);

    const lam0 = 1548.204;
    const z = 0.5;
    const lamObs = observedLineWavelengthA(lam0, z, dv);
    assert.ok(Math.abs(lamObs - lam0 * (1 + z) * expectedFactor) < 1e-10);

    // Snap-back accumulation followed by inverse velocity offset recovers exact dv
    const zAccum = snapBackAccumulateRedshift(z, dv);
    assert.ok(Math.abs(zAccum - effectiveLineRedshift(z, dv)) < 1e-12);
    const recoveredDv = velocityOffsetFromRedshiftKms(zAccum, z);
    assert.ok(Math.abs(recoveredDv - dv) < 1e-6, `recovered ${recoveredDv} vs ${dv}`);
  });
});

describe('lineListOverlay collision-avoided label placement', () => {
  it('guarantees zero horizontal overlaps across staggered rows and clamps within plot bounds', () => {
    const plotX = 64;
    const plotW = 600;
    const minGapPx = 6;
    const items = [
      { id: 'a', label: 'H I Lyα', tickX: 66, widthPx: 58, priority: 1 as const },
      { id: 'b', label: 'Si II 1260', tickX: 74, widthPx: 66, priority: 2 as const },
      { id: 'c', label: 'O VI 1032', tickX: 300, widthPx: 64, priority: 1 as const },
      { id: 'd', label: 'C II 1036', tickX: 310, widthPx: 64, priority: 1 as const },
      { id: 'e', label: 'O VI 1038', tickX: 315, widthPx: 64, priority: 3 as const },
      { id: 'f', label: 'C IV 1548', tickX: 660, widthPx: 66, priority: 1 as const },
    ];

    const placed = layoutLineTickLabels(items, plotX, plotW, {
      maxRows: 2,
      minGapPx,
      edgePadPx: 4,
    });

    assert.equal(placed.length, items.length);

    // Every visible label must stay strictly inside [plotX + 4, plotX + plotW - 4]
    const visible = placed.filter((p) => p.visible);
    assert.ok(visible.length >= 4);
    for (const p of visible) {
      const left = p.labelX - p.item.widthPx * 0.5;
      const right = p.labelX + p.item.widthPx * 0.5;
      assert.ok(left >= plotX + 4 - 1e-6, `${p.item.id} clipped left: ${left}`);
      assert.ok(right <= plotX + plotW - 4 + 1e-6, `${p.item.id} clipped right: ${right}`);
    }

    // No two visible labels on the same row may overlap
    for (let i = 0; i < visible.length; i++) {
      for (let j = i + 1; j < visible.length; j++) {
        if (visible[i].row !== visible[j].row) continue;
        const aL = visible[i].labelX - visible[i].item.widthPx * 0.5;
        const aR = visible[i].labelX + visible[i].item.widthPx * 0.5;
        const bL = visible[j].labelX - visible[j].item.widthPx * 0.5;
        const bR = visible[j].labelX + visible[j].item.widthPx * 0.5;
        assert.ok(
          aR + minGapPx <= bL + 1e-6 || bR + minGapPx <= aL + 1e-6,
          `Overlap on row ${visible[i].row} between ${visible[i].item.id} and ${visible[j].item.id}`,
        );
      }
    }

    // Priority-3 item 'e' at crowded x=315 should yield to priority-1 items 'c' and 'd'
    const cPlaced = placed.find((p) => p.item.id === 'c')!;
    const dPlaced = placed.find((p) => p.item.id === 'd')!;
    const ePlaced = placed.find((p) => p.item.id === 'e')!;
    assert.equal(cPlaced.visible, true);
    assert.equal(dPlaced.visible, true);
    assert.notEqual(cPlaced.row, dPlaced.row);
    assert.equal(ePlaced.visible, false);
  });
});

describe('lineListOverlay R8 hardening (invalid redshifts, wavelengths, windows, prototypes)', () => {
  it('keeps catalog IDs unique and all rest wavelengths finite and positive', () => {
    for (const preset of LINE_LIST_PRESETS) {
      const seen = new Set<string>();
      assert.ok(preset.lines.length > 0);
      for (const line of preset.lines) {
        assert.ok(!seen.has(line.id), `duplicate line id ${line.id} in ${preset.id}`);
        seen.add(line.id);
        assert.ok(Number.isFinite(line.lambda0A) && line.lambda0A > 0, `invalid lambda0A for ${line.id}`);
      }
    }
  });

  it('guards getLineListPreset against prototype-pollution and missing keys', () => {
    for (const key of ['__proto__', 'constructor', 'toString', 'valueOf', 'hasOwnProperty', '', null, undefined, 42]) {
      const preset = getLineListPreset(key as unknown as Parameters<typeof getLineListPreset>[0]);
      assert.equal(preset.id, 'cgm-uv');
    }
  });

  it('handles invalid/negative redshifts (1 + z <= 0) and non-finite inputs safely', () => {
    for (const badZ of [-1, -1.5, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(resolveLineOverlayAnchorRedshift('host', badZ, 0.2), 0);
      assert.equal(resolveLineOverlayAnchorRedshift('custom', 0.2, badZ), 0);
      assert.equal(resolveLineOverlayAnchorRedshift('mw', badZ, badZ), 0);
      assert.equal(effectiveLineRedshift(badZ, 0), 0);
      assert.equal(observedLineWavelengthA(1215.6701, badZ, 0), 0);
      assert.ok(Number.isNaN(projectLineVelocityKms(1215.6701, badZ, 1215.6701, 0.2, 0)));
      assert.ok(Number.isNaN(projectLineVelocityKms(1215.6701, 0.2, 1215.6701, badZ, 0)));
      assert.ok(Number.isNaN(velocityOffsetFromRedshiftKms(badZ, 0.2)));
      assert.ok(Number.isNaN(velocityOffsetFromRedshiftKms(0.2, badZ)));
    }

    // Valid physical blueshifts (-0.99 <= z < 0) remain intact
    assert.equal(resolveLineOverlayAnchorRedshift('host', -0.001, 0), -0.001);
    assert.ok(Math.abs(observedLineWavelengthA(1000, -0.5, 0) - 500) < 1e-12);
    assert.equal(projectLineVelocityKms(1215.6701, -0.5, 1215.6701, -0.5, 0), 0);

    // Extreme finite redshift ratio does not overflow r^2 to NaN
    const vHigh = velocityOffsetFromRedshiftKms(1e200, 0);
    assert.ok(Number.isFinite(vHigh) && Math.abs(vHigh - C_KMS) < 1e-6);
    const vLow = velocityOffsetFromRedshiftKms(0, 1e200);
    assert.ok(Number.isFinite(vLow) && Math.abs(vLow + C_KMS) < 1e-6);
    assert.equal(observedLineWavelengthA(1e308, 10, 0), 0);
    assert.equal(observedLineWavelengthA(1e-305, 1e308, 2e5), 0);
    assert.ok(Object.is(resolveLineOverlayAnchorRedshift('host', -0, 0), 0));
    assert.equal(snapBackAccumulateRedshift(1e308, 3000), 15.0);
    assert.equal(snapBackAccumulateRedshift(0.2, Number.NaN), 0.2);
  });

  it('rejects NaN/Inf/non-positive rest wavelengths and non-finite velocity windows, while normalizing inverted windows', () => {
    for (const badLam of [0, -1215.67, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(observedLineWavelengthA(badLam, 0.2, 0), 0);
      assert.ok(Number.isNaN(projectLineVelocityKms(badLam, 0.2, 1215.6701, 0.2, 0)));
      assert.ok(Number.isNaN(projectLineVelocityKms(1215.6701, 0.2, badLam, 0.2, 0)));
      assert.deepEqual(
        projectPresetLinesInWindow('cgm-uv', {
          activeIonLambda0A: badLam,
          zSys: 0.2,
          zList: 0.2,
          vMin: -500,
          vMax: 500,
        }),
        [],
      );
    }

    // Non-finite velocity windows must return [] rather than leaking all catalog entries
    for (const [vMin, vMax] of [
      [Number.NaN, 500],
      [-500, Number.NaN],
      [Number.NEGATIVE_INFINITY, 500],
      [-500, Number.POSITIVE_INFINITY],
    ]) {
      assert.deepEqual(
        projectPresetLinesInWindow('cgm-uv', {
          activeIonLambda0A: 1031.9261,
          zSys: 0.2,
          zList: 0.2,
          vMin,
          vMax,
        }),
        [],
      );
    }

    // Invalid redshifts produce [] in projectPresetLinesInWindow
    assert.deepEqual(
      projectPresetLinesInWindow('cgm-uv', {
        activeIonLambda0A: 1031.9261,
        zSys: -1.5,
        zList: 0.2,
        vMin: -2000,
        vMax: 2000,
      }),
      [],
    );
    assert.deepEqual(
      projectPresetLinesInWindow('cgm-uv', {
        activeIonLambda0A: 1031.9261,
        zSys: 0.2,
        zList: -1,
        vMin: -2000,
        vMax: 2000,
      }),
      [],
    );

    // Inverted finite window [2000, -2000] normalizes identically to [-2000, 2000]
    const normal = projectPresetLinesInWindow('cgm-uv', {
      activeIonLambda0A: 1031.9261,
      zSys: 0.2,
      zList: 0.2,
      vMin: -2000,
      vMax: 2000,
    });
    const inverted = projectPresetLinesInWindow('cgm-uv', {
      activeIonLambda0A: 1031.9261,
      zSys: 0.2,
      zList: 0.2,
      vMin: 2000,
      vMax: -2000,
    });
    assert.ok(normal.length >= 3);
    assert.deepEqual(inverted, normal);
  });

  it('handles empty lists and non-finite geometry/options in layoutLineTickLabels and formatters', () => {
    assert.deepEqual(layoutLineTickLabels([], 0, 500), []);
    assert.deepEqual(
      layoutLineTickLabels([{ id: 'a', label: 'A', tickX: 100, widthPx: 40, priority: 1 }], Number.NaN, 500),
      [],
    );
    assert.deepEqual(
      layoutLineTickLabels([{ id: 'a', label: 'A', tickX: 100, widthPx: 40, priority: 1 }], 0, Number.POSITIVE_INFINITY),
      [],
    );
    assert.deepEqual(
      layoutLineTickLabels([{ id: 'a', label: 'A', tickX: 100, widthPx: 40, priority: 1 }], 0, 4),
      [],
    );

    const mixed = layoutLineTickLabels(
      [
        { id: 'nan-x', label: 'BadX', tickX: Number.NaN, widthPx: 40, priority: 1 },
        { id: 'inf-w', label: 'BadW', tickX: 150, widthPx: Number.POSITIVE_INFINITY, priority: 2 },
        { id: 'ok', label: 'OK', tickX: 300, widthPx: 50, priority: 1 },
      ],
      0,
      500,
      { maxRows: Number.NaN, minGapPx: -10, edgePadPx: Number.NaN },
    );
    assert.equal(mixed.length, 3);
    assert.equal(mixed[0].visible, false);
    assert.equal(mixed[1].visible, true);
    assert.ok(Number.isFinite(mixed[1].labelX));
    assert.equal(mixed[2].visible, true);
    assert.ok(Number.isFinite(mixed[2].labelX));

    // Extreme maxRows is capped to items.length instead of allocating an unbounded array
    const hugeMaxRows = layoutLineTickLabels(
      [
        { id: 'a', label: 'A', tickX: 100, widthPx: 40, priority: 1 },
        { id: 'b', label: 'B', tickX: 105, widthPx: 40, priority: 2 },
      ],
      0,
      500,
      { maxRows: 1e9 },
    );
    assert.equal(hugeMaxRows.length, 2);
    assert.equal(hugeMaxRows[0].visible, true);
    assert.equal(hugeMaxRows[1].visible, true);
    assert.notEqual(hugeMaxRows[0].row, hugeMaxRows[1].row);

    assert.equal(formatDeltaVelocityKms(Number.NaN), '0 km/s');
    assert.equal(formatDeltaVelocityKms(Number.POSITIVE_INFINITY), '0 km/s');
    assert.equal(formatDeltaVelocityKms(-0), '0 km/s');
    assert.equal(formatRedshiftReadout(Number.NaN), 'z = 0.0000');
    assert.equal(formatRedshiftReadout(Number.NEGATIVE_INFINITY), 'z = 0.0000');
    assert.equal(formatRedshiftReadout(-0), 'z = 0.0000');
  });
});
