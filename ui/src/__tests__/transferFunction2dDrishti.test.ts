import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_TF2D_GRADIENT_BINS,
  DEFAULT_TF2D_VALUE_BINS,
  MAX_TF2D_GRADIENT_BINS,
  MAX_TF2D_VALUE_BINS,
  MIN_TF2D_BINS,
  TF2D_SCHEMA_VERSION,
  applyTransferFunction2DPresetToState,
  blendScientificShading,
  blendTransferFunction2DLuts,
  buildTransferFunction2DLut,
  deserializeTransferFunction2DConfig,
  evaluateWidget2D,
  getTransferFunction2DPreset,
  isTransferFunction2DPresetId,
  listTransferFunction2DPresets,
  sampleTransferFunction2DLut,
  sanitizeTransferFunction2DConfig,
  sanitizeWidget,
  serializeTransferFunction2DConfig,
  type GaussianWidget2D,
  type TransferFunction2DPresetId,
  type TrapezoidWidget2D,
} from '../lib/transferFunction2d';

const ALL_PRESET_IDS: readonly TransferFunction2DPresetId[] = [
  'filament-shock-boundaries',
  'multi-phase-core-halo',
  'optically-thin-emission',
  'iso-surface-shells',
];

describe('Wave 88E Drishti-Inspired 2D Gradient-Magnitude Transfer Function Engine', () => {
  test('registers all 4 astrophysics presets with descriptive names', () => {
    const listed = listTransferFunction2DPresets();
    assert.equal(listed.length, 4);
    assert.deepEqual(
      listed.map((p) => p.id),
      ALL_PRESET_IDS,
    );
    assert.deepEqual(
      listed.map((p) => p.name),
      [
        'Filament & Shock Boundaries',
        'Multi-Phase Core + Halo',
        'Optically Thin Emission',
        'Iso-Surface Shells',
      ],
    );
    for (const item of listed) {
      assert.ok(item.description.length > 20);
    }
  });

  test('all presets build valid finite RGBA [0..255] LUTs on default 256x64 and custom grids', () => {
    for (const presetId of ALL_PRESET_IDS) {
      const cfg = getTransferFunction2DPreset(presetId);
      const lut = buildTransferFunction2DLut(cfg);

      assert.equal(lut.valueBins, DEFAULT_TF2D_VALUE_BINS);
      assert.equal(lut.gradientBins, DEFAULT_TF2D_GRADIENT_BINS);
      assert.equal(lut.rgba.length, DEFAULT_TF2D_VALUE_BINS * DEFAULT_TF2D_GRADIENT_BINS * 4);

      for (let i = 0; i < lut.rgba.length; i++) {
        const byte = lut.rgba[i];
        assert.ok(Number.isFinite(byte), `non-finite channel at index ${i} in ${presetId}`);
        assert.ok(Number.isInteger(byte), `non-integer channel at index ${i} in ${presetId}`);
        assert.ok(byte >= 0 && byte <= 255, `out-of-range channel ${byte} at index ${i} in ${presetId}`);
      }

      assert.ok(lut.stats.maxAlpha > 40, `preset ${presetId} should produce visible non-zero opacity`);
      assert.ok(lut.stats.minAlpha >= 0 && lut.stats.minAlpha <= lut.stats.maxAlpha);
      assert.ok(Number.isFinite(lut.stats.boundaryContrastRatio));

      // Custom configurable grid dimensions
      const smallLut = buildTransferFunction2DLut(cfg, { valueBins: 64, gradientBins: 16 });
      assert.equal(smallLut.valueBins, 64);
      assert.equal(smallLut.gradientBins, 16);
      assert.equal(smallLut.rgba.length, 64 * 16 * 4);
    }
  });

  test('gradient emphasis increases boundary opacity relative to uniform interior', () => {
    // Filament & Shock Boundaries and Iso-Surface Shells should strongly emphasize high |grad v|
    for (const presetId of ['filament-shock-boundaries', 'iso-surface-shells'] as const) {
      const cfg = getTransferFunction2DPreset(presetId);
      const lut = buildTransferFunction2DLut(cfg);
      assert.ok(
        lut.stats.meanBoundaryAlpha > lut.stats.meanInteriorAlpha * 3,
        `${presetId} boundary alpha (${lut.stats.meanBoundaryAlpha}) should greatly exceed interior (${lut.stats.meanInteriorAlpha})`,
      );
    }

    // At a representative filament scalar value v=0.55, high gradient opacity > uniform interior opacity
    const filamentLut = buildTransferFunction2DLut(
      getTransferFunction2DPreset('filament-shock-boundaries'),
    );
    const interiorSample = sampleTransferFunction2DLut(filamentLut, 0.55, 0.0);
    const boundarySample = sampleTransferFunction2DLut(filamentLut, 0.55, 0.8);
    assert.ok(
      boundarySample[3] > interiorSample[3] + 100,
      `expected boundary alpha (${boundarySample[3]}) >> interior alpha (${interiorSample[3]})`,
    );

    // Increasing shading.gradientEmphasis raises boundary opacity while preserving g=0 interior
    const baseCfg = getTransferFunction2DPreset('multi-phase-core-halo');
    const lowGradCfg = {
      ...baseCfg,
      shading: { ...baseCfg.shading, gradientEmphasis: 0.0 },
    };
    const highGradCfg = {
      ...baseCfg,
      shading: { ...baseCfg.shading, gradientEmphasis: 2.5 },
    };
    const lowGradLut = buildTransferFunction2DLut(lowGradCfg);
    const highGradLut = buildTransferFunction2DLut(highGradCfg);

    const lowInterior = sampleTransferFunction2DLut(lowGradLut, 0.25, 0.0)[3];
    const highInterior = sampleTransferFunction2DLut(highGradLut, 0.25, 0.0)[3];
    assert.equal(highInterior, lowInterior, 'g=0 interior opacity should remain invariant to gradientEmphasis');

    const lowBoundary = sampleTransferFunction2DLut(lowGradLut, 0.55, 0.85)[3];
    const highBoundary = sampleTransferFunction2DLut(highGradLut, 0.55, 0.85)[3];
    assert.ok(
      highBoundary > lowBoundary,
      `higher gradientEmphasis should boost boundary alpha (${highBoundary} > ${lowBoundary})`,
    );
  });

  test('trapezoid and Gaussian widget bounds clamp safely for out-of-range, inverted, and NaN inputs', () => {
    const wildTrap: TrapezoidWidget2D = {
      id: '  ',
      label: '',
      kind: 'trapezoid',
      enabled: true,
      valueMin: 1.8,
      valueLow: -0.4,
      valueHigh: Number.NaN,
      valueMax: 0.35,
      gradientMin: 0.9,
      gradientLow: 0.2,
      gradientHigh: Number.POSITIVE_INFINITY,
      gradientMax: -2.0,
      topWidthScale: 99,
      colorLow: [-1, Number.NaN, 2.5],
      colorHigh: [Number.NEGATIVE_INFINITY, 0.5, 4.0],
      opacity: 3.2,
      gradientPower: -5,
    };

    const cleanTrap = sanitizeWidget(wildTrap, 2);
    assert.equal(cleanTrap.kind, 'trapezoid');
    if (cleanTrap.kind === 'trapezoid') {
      assert.equal(cleanTrap.id, 'widget-3');
      assert.equal(cleanTrap.label, 'Widget 3');
      assert.ok(cleanTrap.valueMin >= 0 && cleanTrap.valueMin <= cleanTrap.valueLow);
      assert.ok(cleanTrap.valueLow <= cleanTrap.valueHigh && cleanTrap.valueHigh <= cleanTrap.valueMax);
      assert.ok(cleanTrap.valueMax <= 1);
      assert.ok(cleanTrap.gradientMin >= 0 && cleanTrap.gradientMin <= cleanTrap.gradientLow);
      assert.ok(
        cleanTrap.gradientLow <= cleanTrap.gradientHigh && cleanTrap.gradientHigh <= cleanTrap.gradientMax,
      );
      assert.ok(cleanTrap.gradientMax <= 1);
      assert.ok((cleanTrap.topWidthScale ?? 1) >= 0.1 && (cleanTrap.topWidthScale ?? 1) <= 3.0);
      assert.ok((cleanTrap.gradientPower ?? 1) >= 0.1 && (cleanTrap.gradientPower ?? 1) <= 8.0);
      assert.ok(cleanTrap.opacity >= 0 && cleanTrap.opacity <= 1);
      for (const ch of [...cleanTrap.colorLow, ...cleanTrap.colorHigh]) {
        assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1);
      }
    }

    const wildGauss: GaussianWidget2D = {
      id: 'g-wild',
      label: 'Wild Gaussian',
      kind: 'gaussian',
      enabled: true,
      valueCenter: Number.NaN,
      valueSigma: 0,
      gradientCenter: 5.5,
      gradientSigma: -1,
      tilt: 1.5,
      color: [2, -3, Number.NaN],
      edgeColor: [Number.POSITIVE_INFINITY, 0.2, -0.5],
      opacity: Number.POSITIVE_INFINITY,
    };

    const cleanGauss = sanitizeWidget(wildGauss, 0);
    assert.equal(cleanGauss.kind, 'gaussian');
    if (cleanGauss.kind === 'gaussian') {
      assert.ok(cleanGauss.valueCenter >= 0 && cleanGauss.valueCenter <= 1);
      assert.ok(cleanGauss.valueSigma >= 0.005 && cleanGauss.valueSigma <= 1);
      assert.ok(cleanGauss.gradientCenter >= 0 && cleanGauss.gradientCenter <= 1);
      assert.ok(cleanGauss.gradientSigma >= 0.005 && cleanGauss.gradientSigma <= 1);
      assert.ok((cleanGauss.tilt ?? 0) >= -0.9 && (cleanGauss.tilt ?? 0) <= 0.9);
      assert.ok(cleanGauss.opacity >= 0 && cleanGauss.opacity <= 1);
    }

    // Evaluate sanitized widgets at extreme inputs -> finite RGBA in [0..1]
    const evalTrap = evaluateWidget2D(wildTrap, Number.NaN, 10);
    const evalGauss = evaluateWidget2D(wildGauss, -5, Number.POSITIVE_INFINITY);
    for (const sample of [evalTrap, evalGauss]) {
      for (const ch of [sample.r, sample.g, sample.b, sample.a]) {
        assert.ok(Number.isFinite(ch) && ch >= 0 && ch <= 1);
      }
    }

    // Grid bin clamping in config sanitization
    const extremeCfg = sanitizeTransferFunction2DConfig({
      valueBins: 99999,
      gradientBins: -12,
      widgets: [wildTrap, wildGauss],
    });
    assert.equal(extremeCfg.valueBins, MAX_TF2D_VALUE_BINS);
    assert.equal(extremeCfg.gradientBins, MIN_TF2D_BINS);

    const clampedLut = buildTransferFunction2DLut(extremeCfg, {
      valueBins: 1,
      gradientBins: 9999,
    });
    assert.equal(clampedLut.valueBins, MIN_TF2D_BINS);
    assert.equal(clampedLut.gradientBins, MAX_TF2D_GRADIENT_BINS);
  });

  test('serialization round-trips cleanly and recovers safely from malformed payloads', () => {
    for (const presetId of ALL_PRESET_IDS) {
      const original = getTransferFunction2DPreset(presetId);
      const encoded = serializeTransferFunction2DConfig(original);
      const decoded = deserializeTransferFunction2DConfig(encoded);

      assert.equal(decoded.version, TF2D_SCHEMA_VERSION);
      assert.deepEqual(decoded, original);

      // Re-building the LUT from the deserialized config must be byte-identical
      const lutOriginal = buildTransferFunction2DLut(original);
      const lutDecoded = buildTransferFunction2DLut(decoded);
      assert.deepEqual(lutDecoded.rgba, lutOriginal.rgba);
    }

    // Malformed JSON and non-object inputs fall back cleanly without throwing
    const fromBadJson = deserializeTransferFunction2DConfig('{not-valid-json', 'iso-surface-shells');
    assert.equal(fromBadJson.presetId, 'iso-surface-shells');

    const fromArray = deserializeTransferFunction2DConfig('[1,2,3]', 'optically-thin-emission');
    assert.equal(fromArray.presetId, 'optically-thin-emission');

    const fromNull = deserializeTransferFunction2DConfig(null, 'multi-phase-core-halo');
    assert.equal(fromNull.presetId, 'multi-phase-core-halo');

    // Inherited Object.prototype keys must never be accepted as preset IDs or colormaps
    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf', 'hasOwnProperty']) {
      assert.equal(isTransferFunction2DPresetId(protoKey), false);
      const fromProtoJson = deserializeTransferFunction2DConfig(
        JSON.stringify({ presetId: protoKey, baseColormap: protoKey }),
      );
      assert.equal(fromProtoJson.presetId, 'custom');
      assert.equal(fromProtoJson.baseColormap, 'inferno');
      assert.ok(Array.isArray(fromProtoJson.widgets) && fromProtoJson.widgets.length > 0);
      const fromProtoPreset = getTransferFunction2DPreset(protoKey as TransferFunction2DPresetId);
      assert.equal(fromProtoPreset.presetId, 'filament-shock-boundaries');
      const lut = buildTransferFunction2DLut(fromProtoJson, { valueBins: 16, gradientBins: 8 });
      assert.equal(lut.rgba.length, 16 * 8 * 4);
    }
  });

  test('smooth LUT blending and shading interpolation handle matching and mismatched grids', () => {
    const lutA = buildTransferFunction2DLut(getTransferFunction2DPreset('filament-shock-boundaries'), {
      valueBins: 64,
      gradientBins: 32,
    });
    const lutB = buildTransferFunction2DLut(getTransferFunction2DPreset('optically-thin-emission'), {
      valueBins: 64,
      gradientBins: 32,
    });

    const atStart = blendTransferFunction2DLuts(lutA, lutB, 0);
    const atEnd = blendTransferFunction2DLuts(lutA, lutB, 1);
    const atMid = blendTransferFunction2DLuts(lutA, lutB, 0.5, { smoothstep: true });

    assert.deepEqual(atStart.rgba, lutA.rgba);
    assert.deepEqual(atEnd.rgba, lutB.rgba);
    assert.equal(atMid.rgba.length, lutA.rgba.length);

    // Every blended channel must lie between min(A, B) and max(A, B) (within 1 LSB rounding)
    for (let i = 0; i < atMid.rgba.length; i++) {
      const lo = Math.min(lutA.rgba[i], lutB.rgba[i]);
      const hi = Math.max(lutA.rgba[i], lutB.rgba[i]);
      assert.ok(
        atMid.rgba[i] >= lo - 1 && atMid.rgba[i] <= hi + 1,
        `blended byte ${atMid.rgba[i]} outside [${lo}, ${hi}] at index ${i}`,
      );
    }

    // Mismatched grid sizes resample cleanly onto target grid
    const lutSmall = buildTransferFunction2DLut(getTransferFunction2DPreset('iso-surface-shells'), {
      valueBins: 32,
      gradientBins: 16,
    });
    const blendedResampled = blendTransferFunction2DLuts(lutSmall, lutB, 0.4);
    assert.equal(blendedResampled.valueBins, 64);
    assert.equal(blendedResampled.gradientBins, 32);
    assert.equal(blendedResampled.rgba.length, 64 * 32 * 4);

    // Shading blend midpoint check
    const shA = getTransferFunction2DPreset('filament-shock-boundaries').shading;
    const shB = getTransferFunction2DPreset('optically-thin-emission').shading;
    const shMid = blendScientificShading(shA, shB, 0.5);
    assert.ok(Math.abs(shMid.ambient - 0.5 * (shA.ambient + shB.ambient)) < 1e-6);
    assert.ok(Math.abs(shMid.gradientEmphasis - 0.5 * (shA.gradientEmphasis + shB.gradientEmphasis)) < 1e-6);
  });

  test('applying a 2D TF preset never mutates user overlay toggles or stops camera orbit', () => {
    const viewerState = {
      camera: {
        autoOrbit: true,
        orbitSpeed: 0.42,
        orbitReverse: false,
        fov: 45,
      },
      overlays: {
        showVirialSphere: true,
        showTriad: true,
        showScaleBar: false,
        showSightlines: true,
        showImpactRings: true,
        showVelocityVectors: false,
      },
    };
    const snapshotBefore = JSON.stringify(viewerState);

    for (const presetId of ALL_PRESET_IDS) {
      const applied = applyTransferFunction2DPresetToState(viewerState, presetId);
      assert.equal(applied.config.presetId, presetId);
      assert.equal(applied.lut.valueBins, DEFAULT_TF2D_VALUE_BINS);
      assert.equal(applied.lut.gradientBins, DEFAULT_TF2D_GRADIENT_BINS);
      assert.equal(applied.viewerState.camera.autoOrbit, true);
      assert.equal(applied.viewerState.camera.orbitSpeed, 0.42);
      assert.deepEqual(applied.viewerState.overlays, {
        showVirialSphere: true,
        showTriad: true,
        showScaleBar: false,
        showSightlines: true,
        showImpactRings: true,
        showVelocityVectors: false,
      });
    }

    assert.equal(JSON.stringify(viewerState), snapshotBefore);
  });

  test('hardens null/array widgets, negative/NaN widget indices, empty/degenerate LUTs, and NaN/Inf blending', () => {
    for (const badWidget of [null, undefined, 42, 'bad', []]) {
      const clean = sanitizeWidget(badWidget as unknown as TrapezoidWidget2D, Number.NaN);
      assert.equal(clean.id, 'widget-1');
      assert.equal(clean.label, 'Widget 1');
      assert.equal(clean.enabled, false);
      assert.equal(clean.opacity, 0);
      assert.deepEqual(evaluateWidget2D(badWidget as unknown as TrapezoidWidget2D, 0.5, 0.5), {
        r: 0,
        g: 0,
        b: 0,
        a: 0,
      });
    }

    const negIdx = sanitizeWidget(null as unknown as TrapezoidWidget2D, -5);
    assert.equal(negIdx.id, 'widget-1');

    // Empty / degenerate / short / non-finite LUTs never throw or return NaN
    const badLuts = [
      null,
      undefined,
      { valueBins: 0, gradientBins: 0, rgba: new Uint8Array(0), stats: { minAlpha: 0, maxAlpha: 0, meanInteriorAlpha: 0, meanBoundaryAlpha: 0, boundaryContrastRatio: 1 } },
      { valueBins: -4, gradientBins: 4, rgba: new Uint8Array(64), stats: { minAlpha: 0, maxAlpha: 0, meanInteriorAlpha: 0, meanBoundaryAlpha: 0, boundaryContrastRatio: 1 } },
      { valueBins: Number.NaN, gradientBins: 4, rgba: new Uint8Array(64), stats: { minAlpha: 0, maxAlpha: 0, meanInteriorAlpha: 0, meanBoundaryAlpha: 0, boundaryContrastRatio: 1 } },
      { valueBins: 4, gradientBins: 4, rgba: new Uint8Array(8), stats: { minAlpha: 0, maxAlpha: 0, meanInteriorAlpha: 0, meanBoundaryAlpha: 0, boundaryContrastRatio: 1 } },
    ];
    for (const bad of badLuts) {
      assert.deepEqual(sampleTransferFunction2DLut(bad as ReturnType<typeof buildTransferFunction2DLut>, 0.5, 0.5), [0, 0, 0, 0]);
      const blendedToBad = blendTransferFunction2DLuts(
        bad as ReturnType<typeof buildTransferFunction2DLut>,
        bad as ReturnType<typeof buildTransferFunction2DLut>,
        0.5,
      );
      assert.equal(blendedToBad.valueBins, 0);
      assert.equal(blendedToBad.gradientBins, 0);
      assert.equal(blendedToBad.rgba.length, 0);
      assert.equal(blendedToBad.stats.minAlpha, 0);
      assert.equal(blendedToBad.stats.maxAlpha, 0);
      assert.ok(Number.isFinite(blendedToBad.stats.boundaryContrastRatio));
    }

    // Valid 1x1 single-texel LUT samples cleanly without div-by-zero
    const singleTexel = {
      valueBins: 1,
      gradientBins: 1,
      rgba: new Uint8Array([10, 20, 30, 40]),
      stats: { minAlpha: 40, maxAlpha: 40, meanInteriorAlpha: 40, meanBoundaryAlpha: 40, boundaryContrastRatio: 1 },
    };
    assert.deepEqual(sampleTransferFunction2DLut(singleTexel, 0.7, 0.3), [10, 20, 30, 40]);

    // Blending from an invalid LUT into a valid LUT with NaN/Inf/out-of-range t yields finite bytes
    const validTo = buildTransferFunction2DLut(getTransferFunction2DPreset('filament-shock-boundaries'), {
      valueBins: 8,
      gradientBins: 8,
    });
    for (const t of [Number.NaN, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, -2, 3]) {
      const res = blendTransferFunction2DLuts(badLuts[2] as ReturnType<typeof buildTransferFunction2DLut>, validTo, t, { smoothstep: true });
      assert.equal(res.valueBins, 8);
      assert.equal(res.gradientBins, 8);
      assert.equal(res.rgba.length, 8 * 8 * 4);
      for (const b of res.rgba) {
        assert.ok(Number.isFinite(b) && b >= 0 && b <= 255);
      }
    }

    // blendScientificShading clamps NaN/negative/out-of-bounds shading params safely
    const blendedShading = blendScientificShading(
      { ambient: Number.NaN, diffuse: -1, specular: 5, shininess: 0, gradientEmphasis: -2, opacityScale: Number.POSITIVE_INFINITY, emissionBoost: 9 },
      getTransferFunction2DPreset('iso-surface-shells').shading,
      Number.NaN,
    );
    assert.equal(blendedShading.ambient, 0.28);
    assert.equal(blendedShading.diffuse, 0);
    assert.equal(blendedShading.specular, 1);
    assert.equal(blendedShading.shininess, 1);
    assert.equal(blendedShading.gradientEmphasis, 0);
    assert.equal(blendedShading.opacityScale, 1);
    assert.equal(blendedShading.emissionBoost, 2);

    // Null/undefined config and JSON with __proto__ payload stay safe
    const fromNullCfg = sanitizeTransferFunction2DConfig(null);
    assert.equal(fromNullCfg.presetId, 'custom');
    assert.ok(fromNullCfg.widgets.length > 0);
    const fromSerializedNull = deserializeTransferFunction2DConfig(
      serializeTransferFunction2DConfig(null as unknown as ReturnType<typeof getTransferFunction2DPreset>),
    );
    assert.equal(fromSerializedNull.presetId, 'custom');
    const polluted = deserializeTransferFunction2DConfig('{"__proto__":{"polluted":true},"presetId":"__proto__","widgets":[]}');
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
    assert.equal(polluted.presetId, 'custom');
    assert.deepEqual(polluted.widgets, []);
  });
});
