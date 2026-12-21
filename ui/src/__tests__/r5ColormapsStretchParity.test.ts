import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import * as tsColormaps from '../engine/colormaps';
import {
  COLORMAP_2D_LIST,
  clampVminVmax,
  colormap2DCssGradient,
  computePercentileRange,
  getColormap2DLut,
} from '../lib/colormaps2d';
import {
  evalStretchValue,
  prepareStretchContext,
  type InspectorStretchMode,
  type StretchContext,
} from '../components/Observatory2DInspector';
import { stretchValue } from '../components/GalfitToolkitModal';
import { sampleColorbarStretchFraction } from '../components/FitsWorkspace';
import * as jsColormaps from '../../../portals/shared/js/colormaps.js';
// @ts-expect-error -- plain JS portal parity module
import { attachRenderStudioParity } from '../../../portals/cgm/js/renderStudioCompat.js';

const REPO_ROOT = resolve(process.cwd(), '..');

const ALL_STRETCH_MODES: readonly InspectorStretchMode[] = [
  'linear',
  'log',
  'sqrt',
  'asinh',
  'symlog',
  'zscale',
  'hist_eq',
];

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function makeStubParity() {
  const lutTexData = new Uint8Array(256 * 4);
  const parity = attachRenderStudioParity({
    T: {
      Vector3: class {
        constructor(public x = 0, public y = 0, public z = 0) {}
        set() {}
        crossVectors() {}
        lengthSq() {
          return 0;
        }
        normalize() {}
      },
      Vector2: class {
        constructor(public x = 0, public y = 0) {}
        set() {}
      },
    },
    RM: {
      material: { fragmentShader: '' },
      lutTex: { image: { data: lutTexData }, needsUpdate: false },
    },
    U: null,
    accRT: null,
    accType: 0,
    blitScene: null,
    blitCam: null,
    blitMat: null,
    renderer: null,
    canvas: null,
    el: null,
    layer: {},
    STAR_DEFAULT: { mu0: 21.5 },
    CMAPS: jsColormaps.NAMES,
    lut: jsColormaps.lut,
    getLastCmap: () => null,
    setLastCmap: () => {},
    setTransfer: () => {},
    baseSetStars: () => {},
    setGuides: () => {},
    setLines: () => {},
    setProjectionMode: () => {},
    setFov: () => {},
    setOrbit: () => {},
    getFullOrbit: () => false,
    getOrbitDeg: () => 0,
    setOrbitDeg: () => {},
    getMode: () => 'volume',
    render: () => {},
  });
  return parity as {
    buildStudioLutBytes: (
      cmapId: string,
      gammaVal: unknown,
      scaleMode: string,
      isoEnabled: boolean,
      isoThreshold: unknown,
    ) => Uint8Array;
  };
}

function extractViewer3dBuildStudioLutBytes(
  lutFn: (name: string, n?: number) => Uint8Array,
): (
  cmapId: string,
  gammaVal: unknown,
  scaleMode: string,
  isoEnabled: boolean,
  isoThreshold: unknown,
) => Uint8Array {
  const src = readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/viewer3d.js'), 'utf8');
  const match = src.match(/function buildStudioLutBytes\([\s\S]*?\n  \}/);
  assert.ok(match, 'viewer3d.js must define buildStudioLutBytes');
  const factory = new Function('lut', `${match[0]}; return buildStudioLutBytes;`) as (
    fn: (name: string, n?: number) => Uint8Array,
  ) => (
    cmapId: string,
    gammaVal: unknown,
    scaleMode: string,
    isoEnabled: boolean,
    isoThreshold: unknown,
  ) => Uint8Array;
  return factory(lutFn);
}

describe('R5 Track 3 Wave 3 PR A: Colormap parity (ui/ TS vs portals/ JS)', () => {
  it('keeps identical tables, aliases, LUTs across sizes, and CSS gradients between TS and JS', () => {
    assert.deepEqual(tsColormaps.STOPS, jsColormaps.STOPS);
    assert.deepEqual(tsColormaps.VEL_STOPS, jsColormaps.VEL_STOPS);
    assert.deepEqual(tsColormaps.ALIASES, jsColormaps.ALIASES);
    assert.deepEqual(tsColormaps.NAMES, jsColormaps.NAMES);
    assert.deepEqual(tsColormaps.VEL_NAMES, jsColormaps.VEL_NAMES);

    const names = new Set<string>([
      ...jsColormaps.NAMES,
      ...jsColormaps.VEL_NAMES.signed,
      ...jsColormaps.VEL_NAMES.unsigned,
      ...Object.keys(jsColormaps.ALIASES),
    ]);

    for (const name of names) {
      for (const size of [1, 2, 16, 256]) {
        const tsBytes = tsColormaps.lut(name, size);
        const jsBytes = jsColormaps.lut(name, size);
        assert.equal(tsBytes.length, size * 4);
        assert.deepEqual(tsBytes, jsBytes, `LUT mismatch for ${name} (n=${size})`);
        for (let i = 0; i < size; i++) {
          assert.equal(tsBytes[i * 4 + 3], 255);
        }
      }
      assert.equal(tsColormaps.cssGradient(name, 9), jsColormaps.cssGradient(name, 9));
    }

    // Engine-backed 2D colormaps stay byte-exact with portals/shared/js/colormaps.js
    for (const entry of COLORMAP_2D_LIST) {
      const canonical = jsColormaps.ALIASES[entry.id] ?? entry.id;
      if (Object.prototype.hasOwnProperty.call(jsColormaps.STOPS, canonical)) {
        assert.deepEqual(
          getColormap2DLut(entry.id, false, 256),
          jsColormaps.lut(entry.id, 256),
          `colormaps2d '${entry.id}' drifted from portals/shared/js/colormaps.js`,
        );
      }
    }
  });

  it('matches all four portal luts.json tables within <=1 RGB unit', () => {
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const doc = JSON.parse(
        readFileSync(resolve(REPO_ROOT, `portals/${portal}/data/luts/luts.json`), 'utf8'),
      ) as { luts: Record<string, { hex: string }> };
      for (const [name, entry] of Object.entries(doc.luts)) {
        const expected = hexToBytes(entry.hex);
        const got = tsColormaps.lut(name, 256);
        let maxDiff = 0;
        for (let i = 0; i < 256; i++) {
          for (let c = 0; c < 3; c++) {
            maxDiff = Math.max(maxDiff, Math.abs(got[i * 4 + c] - expected[i * 3 + c]));
          }
          assert.equal(got[i * 4 + 3], 255);
        }
        assert.ok(maxDiff <= 1, `${portal} luts.json '${name}' drifted by ${maxDiff}`);
      }
    }
  });

  it('guards non-finite, non-positive, and fractional sizes in lut() and cssGradient()', () => {
    for (const badN of [0, -1, -100, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      assert.equal(tsColormaps.lut('viridis', badN).length, 0);
      assert.equal(jsColormaps.lut('viridis', badN).length, 0);
      assert.equal(getColormap2DLut('viridis', false, badN).length, 0);
      assert.equal(getColormap2DLut('RdBu', true, badN).length, 0);
    }

    assert.equal(tsColormaps.lut('magma', 4.9).length, 4 * 4);
    assert.equal(jsColormaps.lut('magma', 4.9).length, 4 * 4);
    assert.equal(getColormap2DLut('cubehelix', false, 4.9).length, 4 * 4);

    for (const badStops of [0, 1, -3, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const jsGrad = jsColormaps.cssGradient('plasma', badStops);
      const tsGrad = tsColormaps.cssGradient('plasma', badStops);
      const d2Grad = colormap2DCssGradient('RdBu', false, badStops);
      for (const g of [jsGrad, tsGrad, d2Grad]) {
        assert.match(g, /^linear-gradient\(90deg, rgb\(/);
        assert.equal(g.includes('NaN'), false);
        assert.equal(g.includes('Infinity'), false);
      }
    }
  });

  it('keeps renderStudioCompat and viewer3d buildStudioLutBytes byte-identical across edge inputs', () => {
    const compat = makeStubParity();
    const viewerBuild = extractViewer3dBuildStudioLutBytes(jsColormaps.lut);

    const cases: Array<[string, unknown, string, boolean, unknown]> = [
      ['inferno', 1.0, 'log', false, 0.45],
      ['plasma', 1.6, 'linear', true, 0.0],
      ['turbo', Number.NaN, 'log', true, Number.NaN],
      ['ice-fire', Number.POSITIVE_INFINITY, 'linear', true, Number.POSITIVE_INFINITY],
      ['viridis', 0, 'log', true, ''],
      ['magma', -2, 'linear', true, 1.5],
      ['unknown_cmap', 0.5, 'log', false, 0.5],
    ];

    for (const [cmap, gamma, scale, iso, thr] of cases) {
      const a = compat.buildStudioLutBytes(cmap, gamma, scale, iso, thr);
      const b = viewerBuild(cmap, gamma, scale, iso, thr);
      assert.deepEqual(a, b, `buildStudioLutBytes drift for ${cmap} gamma=${String(gamma)} iso=${String(thr)}`);
      assert.equal(a.length, 256 * 4);
      for (let i = 3; i < a.length; i += 4) assert.equal(a[i], 255);
    }

    // isoThreshold = 0 must clamp to 0.02 (bright band at low end), not silently jump to 0.45
    const isoZero = compat.buildStudioLutBytes('viridis', 1.0, 'log', true, 0);
    const isoClamped = compat.buildStudioLutBytes('viridis', 1.0, 'log', true, 0.02);
    const isoDefault = compat.buildStudioLutBytes('viridis', 1.0, 'log', true, 0.45);
    assert.deepEqual(isoZero, isoClamped);
    assert.notDeepEqual(isoZero, isoDefault);

    // Non-finite gamma falls back to identity gamma = 1.0
    const baseTurbo = jsColormaps.lut('turbo', 256);
    assert.deepEqual(compat.buildStudioLutBytes('turbo', Number.POSITIVE_INFINITY, 'log', false, 0.45), baseTurbo);
    assert.deepEqual(compat.buildStudioLutBytes('turbo', Number.NaN, 'log', false, 0.45), baseTurbo);
  });

  it('guards computePercentileRange and clampVminVmax on non-finite and reversed inputs', () => {
    const arr = new Float64Array([0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
    assert.deepEqual(
      computePercentileRange(arr, 90, 10),
      computePercentileRange(arr, 10, 90),
    );
    const [nanLo, nanHi] = computePercentileRange(arr, Number.NaN, Number.NaN);
    assert.ok(Number.isFinite(nanLo) && Number.isFinite(nanHi) && nanHi > nanLo);

    assert.deepEqual(clampVminVmax(20, 5, 0, 1), [5, 20]);
    const [eqLo, eqHi] = clampVminVmax(-3, -3, 0, 1);
    assert.ok(Number.isFinite(eqLo) && Number.isFinite(eqHi) && eqHi > eqLo);
    assert.deepEqual(clampVminVmax(Number.NaN, Number.NEGATIVE_INFINITY, -2, 8), [-2, 8]);
  });
});

describe('R5 Track 3 Wave 3 PR A: Stretch math edge cases', () => {
  const sampleData = new Float64Array([-100, -10, -1, 0, 1, 10, 100]);
  const probeVals = [
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
    -1e12,
    -100,
    -1,
    -0,
    0,
    1e-30,
    1,
    10,
    100,
    1e12,
  ];

  it('keeps evalStretchValue finite and bounded in [0, 1] across all modes and edge cases', () => {
    const rangeCases: Array<[number, number]> = [
      [0, 100],
      [-100, 100],
      [-100, -10],
      [5, 5], // vmin == vmax > 0
      [0, 0], // vmin == vmax == 0
      [-5, -5], // vmin == vmax < 0
      [100, 0], // vmin > vmax
      [100, -100], // vmin > vmax signed
      [1e-40, 1e-38], // sub-tiny positive range
      [-1e308, 1e308], // span overflows to Infinity
      [Number.NaN, 10],
      [0, Number.POSITIVE_INFINITY],
      [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY],
    ];

    for (const mode of ALL_STRETCH_MODES) {
      for (const diverging of [false, true]) {
        for (const hdr of [false, true]) {
          for (const [lo, hi] of rangeCases) {
            const ctx = prepareStretchContext(sampleData, lo, hi, mode, diverging, hdr, 1.4, 0.45);
            assert.ok(Number.isFinite(ctx.lo) && Number.isFinite(ctx.hi), `${mode} produced non-finite ctx bounds`);
            assert.ok(ctx.hi >= ctx.lo, `${mode} ctx.hi < ctx.lo`);
            for (const v of probeVals) {
              const out = evalStretchValue(ctx, v);
              assert.ok(
                Number.isFinite(out) && out >= 0 && out <= 1,
                `${mode} div=${diverging} hdr=${hdr} [${lo},${hi}] v=${v} -> ${out}`,
              );
            }
          }
        }
      }
    }
  });

  it('handles direct StretchContext with reversed, equal, non-finite limits and non-finite contrast/bias', () => {
    for (const mode of ALL_STRETCH_MODES) {
      const reversed: StretchContext = {
        mode,
        lo: 100,
        hi: 10,
        diverging: false,
        highDynamicRange: mode === 'log' || mode === 'asinh',
        contrast: 1.0,
        bias: 0.5,
        histCdf: mode === 'hist_eq' ? new Float64Array([0, 0.5, 1]) : null,
        customLimits: true,
      };
      const forward: StretchContext = { ...reversed, lo: 10, hi: 100 };
      for (const v of [-5, 0, 10, 55, 100, 500]) {
        assert.equal(evalStretchValue(reversed, v), evalStretchValue(forward, v), `${mode} reversed mismatch at ${v}`);
      }

      const eqCtx: StretchContext = { ...forward, lo: 7, hi: 7 };
      assert.equal(evalStretchValue(eqCtx, 7), 0);
      assert.equal(evalStretchValue({ ...eqCtx, diverging: true }, 7), 0.5);

      const nonFiniteCtx: StretchContext = {
        ...forward,
        lo: Number.NaN,
        hi: Number.POSITIVE_INFINITY,
        contrast: Number.POSITIVE_INFINITY,
        bias: Number.NaN,
      };
      const out = evalStretchValue(nonFiniteCtx, 50);
      assert.ok(Number.isFinite(out) && out >= 0 && out <= 1);
      const outDiv = evalStretchValue({ ...nonFiniteCtx, diverging: true }, 50);
      assert.equal(outDiv, 0.5);

      // Non-finite contrast/bias with valid bounds still stays bounded and finite
      const badCb: StretchContext = { ...forward, contrast: Number.POSITIVE_INFINITY, bias: 0 };
      for (const v of [10, 55, 100]) {
        const cbOut = evalStretchValue(badCb, v);
        assert.ok(Number.isFinite(cbOut) && cbOut >= 0 && cbOut <= 1);
      }
    }
  });

  it('safely handles negative and zero values under log and symlog stretches', () => {
    const pos = new Float64Array([0, 1e-6, 1e-3, 1, 100]);
    for (const hdr of [false, true]) {
      const ctx = prepareStretchContext(pos, -10, 100, 'log', false, hdr, 1.0, 0.5);
      const uNeg = evalStretchValue(ctx, -50);
      const uZero = evalStretchValue(ctx, 0);
      const uLow = evalStretchValue(ctx, 1);
      const uHigh = evalStretchValue(ctx, 100);
      for (const u of [uNeg, uZero, uLow, uHigh]) {
        assert.ok(Number.isFinite(u) && u >= 0 && u <= 1);
      }
      assert.ok(uNeg <= uZero && uZero <= uLow && uLow <= uHigh);
    }

    const symlogCtx = prepareStretchContext(sampleData, -100, 100, 'symlog', true, false, 1.0, 0.5, [-100, 100]);
    assert.ok(Math.abs(evalStretchValue(symlogCtx, 0) - 0.5) < 1e-12);
    assert.ok(Math.abs(evalStretchValue(symlogCtx, -10) + evalStretchValue(symlogCtx, 10) - 1) < 1e-12);
    assert.equal(evalStretchValue(symlogCtx, -500), 0);
    assert.equal(evalStretchValue(symlogCtx, 500), 1);
  });

  it('hardens GalfitToolkitModal.stretchValue on vmin == vmax, vmin > vmax, tiny spans, and overflow', () => {
    for (const mode of ['asinh', 'log', 'linear'] as const) {
      assert.equal(stretchValue(5, 5, 5, mode), 0);
      assert.equal(stretchValue(10, 5, 5, mode), 0);
      assert.equal(stretchValue(Number.NaN, 0, 1, mode), 0);
      assert.equal(stretchValue(Number.NEGATIVE_INFINITY, 0, 1, mode), 0);
      assert.equal(stretchValue(Number.POSITIVE_INFINITY, 0, 1, mode), 0);
      assert.equal(stretchValue(0.5, Number.NaN, 1, mode), 0);
      assert.equal(stretchValue(0.5, 0, Number.POSITIVE_INFINITY, mode), 0);

      // Reversed bounds swap cleanly to match forward bounds
      for (const v of [-5, 0, 25, 50, 100, 200]) {
        assert.equal(stretchValue(v, 100, 0, mode), stretchValue(v, 0, 100, mode));
      }

      // Tiny physical flux span is resolved without collapsing to 0
      const midTiny = stretchValue(5e-13, 0, 1e-12, mode);
      assert.ok(midTiny > 0.4 && midTiny < 1, `${mode} tiny span mid=${midTiny}`);

      // Overflowing span (vmax - vmin === Infinity) stays finite and monotonic
      const loOvf = stretchValue(-1e308, -1e308, 1e308, mode);
      const midOvf = stretchValue(0, -1e308, 1e308, mode);
      const hiOvf = stretchValue(1e308, -1e308, 1e308, mode);
      assert.equal(loOvf, 0);
      assert.ok(midOvf > 0 && midOvf < 1);
      assert.ok(Math.abs(hiOvf - 1) < 1e-12);
    }
  });

  it('hardens FitsWorkspace.sampleColorbarStretchFraction on non-finite and overflowing inputs', () => {
    const ctx = prepareStretchContext(sampleData, 0, 100, 'asinh', false, false, 1.0, 0.5);
    assert.equal(sampleColorbarStretchFraction(ctx, 0, 100, Number.NaN), 0);
    assert.equal(sampleColorbarStretchFraction(ctx, 0, 100, Number.NEGATIVE_INFINITY), 0);
    assert.ok(Math.abs(sampleColorbarStretchFraction(ctx, 0, 100, Number.POSITIVE_INFINITY) - 1) < 1e-12);
    assert.equal(sampleColorbarStretchFraction(ctx, 50, 50, 0.35), 0.35);
    assert.equal(sampleColorbarStretchFraction(ctx, 100, 0, 0.35), 0.35);

    const ovfCtx = prepareStretchContext(sampleData, -1e308, 1e308, 'linear', false, false, 1.0, 0.5);
    assert.equal(sampleColorbarStretchFraction(ovfCtx, -1e308, 1e308, 0), 0);
    assert.ok(Math.abs(sampleColorbarStretchFraction(ovfCtx, -1e308, 1e308, 0.5) - 0.5) < 1e-12);
    assert.ok(Math.abs(sampleColorbarStretchFraction(ovfCtx, -1e308, 1e308, 1) - 1) < 1e-12);
  });
});
