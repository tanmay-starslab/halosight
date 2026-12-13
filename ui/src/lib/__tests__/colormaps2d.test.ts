import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COLORMAP_2D_CATEGORIES,
  COLORMAP_2D_LIST,
  clampVminVmax,
  colormap2DCssGradient,
  computeDataRange,
  computePercentileRange,
  computeSymmetricMaxRange,
  getColormap2DLut,
  isColormap2DId,
  parseColormap2DSpec,
  type Colormap2DId,
} from '../colormaps2d';
import {
  evalStretchValue,
  prepareStretchContext,
  type Map2DDescriptor,
} from '../../components/Observatory2DInspector';
import { FitsWorkspace, paintStretchColorbarRamp } from '../../components/FitsWorkspace';
import { withDom } from '../../test/domHarness';

const REQUIRED_MAPS: readonly Colormap2DId[] = [
  // Perceptually uniform
  'viridis',
  'inferno',
  'magma',
  'plasma',
  'cividis',
  'turbo',
  // Astronomy classics
  'cubehelix',
  'afmhot',
  'bone',
  'gray',
  'gist_heat',
  // Diverging
  'RdBu',
  'coolwarm',
  'bwr',
];

describe('2D Astronomical Colormap Library (colormaps2d.ts)', () => {
  it('exposes all 14 required colormaps in 3 structured categories', () => {
    assert.equal(COLORMAP_2D_CATEGORIES.length, 3);
    assert.deepEqual(
      COLORMAP_2D_CATEGORIES.map((c) => c.id),
      ['perceptual', 'astronomy', 'diverging'],
    );
    const listedIds = COLORMAP_2D_LIST.map((m) => m.id);
    for (const id of REQUIRED_MAPS) {
      assert.ok(listedIds.includes(id), `Missing required colormap: ${id}`);
      assert.equal(isColormap2DId(id), true);
    }
    assert.equal(isColormap2DId('not_a_cmap'), false);
  });

  it('produces valid 256-entry RGBA LUTs with exact RGB bounds for every colormap', () => {
    for (const id of REQUIRED_MAPS) {
      const table = getColormap2DLut(id, false, 256);
      assert.equal(table.length, 256 * 4, `${id} LUT must have 1024 bytes`);
      for (let i = 0; i < 256; i++) {
        const off = i * 4;
        assert.ok(table[off] >= 0 && table[off] <= 255, `${id}[${i}].r out of range`);
        assert.ok(table[off + 1] >= 0 && table[off + 1] <= 255, `${id}[${i}].g out of range`);
        assert.ok(table[off + 2] >= 0 && table[off + 2] <= 255, `${id}[${i}].b out of range`);
        assert.equal(table[off + 3], 255, `${id}[${i}].a must be 255`);
      }
    }

    // Exact endpoint RGB verification for analytical & ColorBrewer colormaps
    const checkEndpoint = (
      id: Colormap2DId,
      first: [number, number, number],
      last: [number, number, number],
    ) => {
      const t = getColormap2DLut(id, false, 256);
      assert.deepEqual([t[0], t[1], t[2]], first, `${id} start RGB mismatch`);
      const end = 255 * 4;
      assert.deepEqual([t[end], t[end + 1], t[end + 2]], last, `${id} end RGB mismatch`);
    };

    checkEndpoint('cubehelix', [0, 0, 0], [255, 255, 255]);
    checkEndpoint('afmhot', [0, 0, 0], [255, 255, 255]);
    checkEndpoint('bone', [0, 0, 0], [255, 255, 255]);
    checkEndpoint('gray', [0, 0, 0], [255, 255, 255]);
    checkEndpoint('gist_heat', [0, 0, 0], [255, 255, 255]);
    checkEndpoint('RdBu', [103, 0, 31], [5, 48, 97]);
    checkEndpoint('bwr', [0, 0, 255], [255, 0, 0]);
    checkEndpoint('viridis', [68, 1, 84], [253, 231, 37]);
    checkEndpoint('inferno', [0, 0, 4], [252, 255, 164]);
    checkEndpoint('magma', [0, 0, 4], [252, 253, 191]);

    // Verify bwr midpoint is white (255, 255, 255)
    const bwr = getColormap2DLut('bwr', false, 255);
    const mid = 127 * 4;
    assert.deepEqual([bwr[mid], bwr[mid + 1], bwr[mid + 2]], [255, 255, 255]);
  });

  it('inverts every colormap symmetrically via both inverted flag and _r suffix', () => {
    for (const id of REQUIRED_MAPS) {
      const fwd = getColormap2DLut(id, false, 256);
      const revFlag = getColormap2DLut(id, true, 256);
      const revSuffix = getColormap2DLut(`${id}_r`, false, 256);
      const doubleInv = getColormap2DLut(`${id}_r`, true, 256);

      for (let k = 0; k < 256; k++) {
        const fOff = k * 4;
        const rOff = (255 - k) * 4;
        assert.equal(revFlag[fOff], fwd[rOff], `${id} inverted R mismatch at ${k}`);
        assert.equal(revFlag[fOff + 1], fwd[rOff + 1], `${id} inverted G mismatch at ${k}`);
        assert.equal(revFlag[fOff + 2], fwd[rOff + 2], `${id} inverted B mismatch at ${k}`);
        assert.equal(revSuffix[fOff], revFlag[fOff], `${id}_r R mismatch at ${k}`);
        assert.equal(doubleInv[fOff], fwd[fOff], `${id}_r double-invert R mismatch at ${k}`);
      }
    }

    assert.deepEqual(parseColormap2DSpec('RdBu_r', false), { base: 'RdBu', inverted: true });
    assert.deepEqual(parseColormap2DSpec('RdBu_r', true), { base: 'RdBu', inverted: false });

    const grad = colormap2DCssGradient('viridis', false, 5);
    assert.ok(grad.startsWith('linear-gradient(90deg, rgb('));

    // Preserve engine colormap aliases (e.g. ice -> tng_ice, grayscale -> grey)
    assert.deepEqual(getColormap2DLut('ice', false, 256), getColormap2DLut('tng_ice', false, 256));
    assert.deepEqual(getColormap2DLut('grayscale', false, 256), getColormap2DLut('gray', false, 256));
    assert.deepEqual(getColormap2DLut('dusk', false, 256), getColormap2DLut('tng_dusk', false, 256));
  });
});

describe('2D Intensity Scaling & Symlog Stretch Math', () => {
  it('computes finite min-max, 1-99% percentile, Sym +/-max, and safe vmin/vmax clamping', () => {
    const vals: Array<number | null> = [null, NaN, -180, -50, 0, 25, 100, 320, Infinity];
    const range = computeDataRange(vals);
    assert.equal(range.min, -180);
    assert.equal(range.max, 320);
    assert.equal(range.finiteCount, 6);

    const sym = computeSymmetricMaxRange(vals);
    assert.deepEqual(sym, [-320, 320]);

    // Percentile range trims extreme outliers
    const arr = new Float64Array(1000);
    for (let i = 0; i < 1000; i++) arr[i] = i;
    arr[0] = -1e6;
    arr[999] = 1e6;
    const [p1, p99] = computePercentileRange(arr, 1, 99);
    assert.ok(p1 >= 8 && p1 <= 12, `Expected p1 near 10, got ${p1}`);
    assert.ok(p99 >= 988 && p99 <= 992, `Expected p99 near 990, got ${p99}`);

    // Clamping handles reversed, equal, and non-finite inputs
    assert.deepEqual(clampVminVmax(200, -100, 0, 1), [-100, 200]);
    const [eqLo, eqHi] = clampVminVmax(5, 5, 0, 1);
    assert.equal(eqLo, 5);
    assert.ok(eqHi > eqLo);
    assert.deepEqual(clampVminVmax(NaN, Infinity, -10, 10), [-10, 10]);
  });

  it('evaluates symlog stretch monotonically and symmetrically through zero', () => {
    const data = new Float64Array([-300, -100, -10, 0, 10, 100, 300]);
    const ctx = prepareStretchContext(data, -300, 300, 'symlog', true, false, 1.0, 0.5, [-300, 300]);
    const uNegMax = evalStretchValue(ctx, -300);
    const uNegMid = evalStretchValue(ctx, -30);
    const uZero = evalStretchValue(ctx, 0);
    const uPosMid = evalStretchValue(ctx, 30);
    const uPosMax = evalStretchValue(ctx, 300);

    assert.ok(Math.abs(uNegMax - 0) < 1e-9);
    assert.ok(Math.abs(uZero - 0.5) < 1e-9);
    assert.ok(Math.abs(uPosMax - 1) < 1e-9);
    assert.ok(Math.abs((uNegMid + uPosMid) - 1) < 1e-9, 'symlog must be antisymmetric around 0.5');
    assert.ok(uNegMax < uNegMid && uNegMid < uZero && uZero < uPosMid && uPosMid < uPosMax);
  });
});

describe('FitsWorkspace Colorbar Studio Runtime & Zero-Fetch Re-Render', () => {
  it('renders categorized colormaps, vmin/vmax, quick-scales, and re-renders 100% client-side with ZERO fetch', async () => {
    await withDom(async ({ document }) => {
      let fetchCalls = 0;
      const origFetch = globalThis.fetch;
      globalThis.fetch = (async () => {
        fetchCalls++;
        throw new Error('Unexpected network fetch during client-side colorbar update');
      }) as typeof fetch;

      const drawnTexts: string[] = [];
      const mockCtx = {
        setTransform() {},
        save() {},
        restore() {},
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        rect() {},
        clip() {},
        moveTo() {},
        lineTo() {},
        stroke() {},
        arc() {},
        fill() {},
        translate() {},
        rotate() {},
        drawImage() {},
        createImageData(w: number, h: number) {
          return { width: w, height: h, data: new Uint8ClampedArray(w * h * 4) };
        },
        putImageData() {},
        measureText(txt: string) {
          return { width: txt.length * 6 };
        },
        fillText(txt: string) {
          drawnTexts.push(txt);
        },
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'top',
        clearRect: () => {},
        imageSmoothingEnabled: false,
      } as unknown as CanvasRenderingContext2D;

      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = (() => mockCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext;

      try {
        const ws = new FitsWorkspace();
        document.body.appendChild(ws.el);

        // Verify all 14 colormap options & swatches are present in DOM, with zero raw title= attributes
        const opts = ws.el.querySelectorAll<HTMLButtonElement>('[data-cmap-id]');
        assert.equal(opts.length, 14);
        assert.equal(ws.el.querySelectorAll('[title]').length, 0, 'Must not use raw title= attributes');

        // Inject a cached 64x64 float velocity map (values in [-180, +320] km/s)
        const w = 64;
        const h = 64;
        const vals = new Float32Array(w * h);
        for (let i = 0; i < vals.length; i++) {
          vals[i] = -180 + (500 * i) / (vals.length - 1);
        }
        const desc: Map2DDescriptor = {
          width: w,
          height: h,
          values: vals,
          yUp: true,
          unit: 'km/s',
          label: 'TNG50 | LOS Velocity (XY)',
          halfExtentKpc: 100,
          redshift: 0.1,
          diverging: true,
        };

        // Attach cached map directly (simulating already-fetched float array)
        const wsAny = ws as unknown as {
          currentMap: Map2DDescriptor | null;
          canvasEl: HTMLCanvasElement;
          inspector: { setStretch: (m: string) => void };
        };
        wsAny.currentMap = desc;
        wsAny.canvasEl.getBoundingClientRect = () =>
          ({ width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600, x: 0, y: 0, toJSON() {} }) as DOMRect;

        ws.redrawCanvas();
        assert.equal(fetchCalls, 0);

        // 1. Change colormap to RdBu + toggle invert (_r)
        ws.setColormap2D('RdBu');
        assert.deepEqual(ws.getColormap2D(), { name: 'RdBu', inverted: false, displayName: 'RdBu' });
        ws.setColormapInverted(true);
        assert.deepEqual(ws.getColormap2D(), { name: 'RdBu', inverted: true, displayName: 'RdBu_r' });

        // 2. Apply Sym +/-max quick scale -> exact [-320, +320] synced to inputs & colorbar ticks
        drawnTexts.length = 0;
        ws.applyQuickScale('sym_max');
        const symLimits = ws.getVminVmax();
        assert.ok(symLimits !== null);
        assert.ok(Math.abs(symLimits[0] - -320) < 1e-3);
        assert.ok(Math.abs(symLimits[1] - 320) < 1e-3);
        assert.ok(drawnTexts.includes('320'), 'Colorbar top tick must reflect +320');
        assert.ok(drawnTexts.includes('-320'), 'Colorbar bottom tick must reflect -320');
        assert.ok(drawnTexts.includes('km/s'), 'Colorbar must display physical units');

        // 3. Apply custom vmin/vmax and symlog stretch
        drawnTexts.length = 0;
        wsAny.inspector.setStretch('symlog');
        ws.setVminVmax(-100, 200);
        assert.deepEqual(ws.getVminVmax(), [-100, 200]);
        assert.ok(drawnTexts.includes('200'), 'Colorbar top tick must update to 200');
        assert.ok(drawnTexts.includes('-100'), 'Colorbar bottom tick must update to -100');

        // 4. Apply Auto (1-99%), Min-Max, and Reset
        ws.applyQuickScale('auto_1_99');
        const autoLimits = ws.getVminVmax()!;
        assert.ok(autoLimits[0] > -180 && autoLimits[1] < 320);

        ws.applyQuickScale('minmax');
        const mmLimits = ws.getVminVmax()!;
        assert.ok(Math.abs(mmLimits[0] - -180) < 1e-3);
        assert.ok(Math.abs(mmLimits[1] - 320) < 1e-3);

        ws.applyQuickScale('reset');
        assert.equal(ws.getColormap2D().inverted, false);

        // 5. Verify paintStretchColorbarRamp handles inverted colormaps cleanly
        paintStretchColorbarRamp(mockCtx, 0, 0, 12, 100, 'bwr', -100, 100, null, true);

        // CRITICAL: ZERO server round-trips across all colormap, invert, stretch, vmin/vmax, and preset updates!
        assert.equal(fetchCalls, 0, 'All 2D colormap/scale updates must be 100% client-side with zero fetch');

        ws.destroy();
      } finally {
        globalThis.fetch = origFetch;
        HTMLCanvasElement.prototype.getContext = origGetContext;
      }
    });
  });
});
