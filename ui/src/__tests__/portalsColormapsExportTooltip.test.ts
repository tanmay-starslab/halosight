import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';

import {
  ALIASES,
  NAMES,
  STOPS,
  VEL_NAMES,
  VEL_STOPS,
  cssGradient,
  lut,
} from '../../../portals/shared/js/colormaps.js';
import {
  buildDeepLink,
  buildFigureVisualCaption,
  buildFilename,
  buildLatexCaption,
  buildLatexFigureBlock,
  drawCMCanvas,
  drawCMPdf,
  drawCMSvg,
  escLatex,
  exportHTML,
  exportJSON,
  exportPDF,
  exportPNG,
  exportSVG,
  exportSpectraPublication,
  formatGalaxyHeaderLines,
  getFieldTexInfo,
  getLegendInfo,
  getScaleInfo,
  injectPngDpi,
  layoutCMText,
  measureCMText,
  projectVisibleSightlines,
  renderHighDPI,
  sceneMeta,
  wrapCMText,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../portals/shared/js/export3d.js';
// @ts-expect-error -- generated plain JS shared portal module
import * as standaloneTooltip from '../../../portals/shared/js/unifiedTooltip.js';
import { settingsStore } from '../state/settings';
import {
  applyStandaloneTooltipSettings,
  standaloneTooltipSettings,
} from '../lib/standaloneTooltipSettings';
import {
  anchorPopupOpen,
  menuOpenElsewhere,
  parseTooltipPayload,
  promoteAncestorTitles,
  promoteNativeTitle,
  promoteSubtreeTitles,
  syncTooltipAriaLabel,
  tipLinesHtml,
} from '../lib/unifiedTooltip';
import { crc32 } from '../utils/binaryExport';

const LT = String.fromCharCode(60);
const GT = String.fromCharCode(62);
const PIPE = String.fromCharCode(124);

function makeScriptTag(body = 'alert(1)'): string {
  return `${LT}script${GT}${body}${LT}/script${GT}`;
}

function makeTinyPngBytes(): Uint8Array {
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ]);
}

function makeTinyPngDataUrl(): string {
  const bytes = makeTinyPngBytes();
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `data:image/png;base64,${btoa(bin)}`;
}

function makeMockCanvas(
  w = 64,
  h = 64,
  opts: {
    noToBlob?: boolean;
    dataUrl?: string;
    shortImageData?: boolean;
    nullCtx?: boolean;
  } = {},
) {
  const ctx = opts.nullCtx
    ? null
    : {
        fillStyle: '#000',
        strokeStyle: '#000',
        lineWidth: 1,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        beginPath() {},
        closePath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        bezierCurveTo() {},
        arc() {},
        rect() {},
        clip() {},
        fill() {},
        stroke() {},
        fillRect() {},
        strokeRect() {},
        setLineDash() {},
        drawImage() {},
        createImageData(iw: number, ih: number) {
          return { data: new Uint8ClampedArray(iw * ih * 4), width: iw, height: ih };
        },
        putImageData() {},
        getImageData(sx: number, sy: number, sw: number, sh: number) {
          void sx;
          void sy;
          const len = opts.shortImageData ? 4 : sw * sh * 4;
          return { data: new Uint8ClampedArray(len), width: sw, height: sh };
        },
      };
  const canvas: Record<string, unknown> = {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    getContext: () => ctx,
    toDataURL: () => opts.dataUrl ?? makeTinyPngDataUrl(),
  };
  if (!opts.noToBlob) {
    canvas.toBlob = (cb: (b: Blob | null) => void) => cb(null);
  }
  return canvas;
}

describe('portals/shared/js/colormaps.js hardening', () => {
  it('freezes all exported lookup tables and name lists', () => {
    assert.equal(Object.isFrozen(STOPS), true);
    assert.equal(Object.isFrozen(ALIASES), true);
    assert.equal(Object.isFrozen(NAMES), true);
    assert.equal(Object.isFrozen(VEL_STOPS), true);
    assert.equal(Object.isFrozen(VEL_NAMES), true);
    assert.equal(Object.isFrozen(VEL_NAMES.signed), true);
    assert.equal(Object.isFrozen(VEL_NAMES.unsigned), true);
    assert.throws(() => {
      (NAMES as string[]).push('evil');
    }, TypeError);
  });

  it('guards NaN, Infinity, negative, null, fractional, and oversized lut() sizes', () => {
    assert.equal(lut('viridis', Number.NaN).length, 0);
    assert.equal(lut('viridis', Number.POSITIVE_INFINITY).length, 0);
    assert.equal(lut('viridis', Number.NEGATIVE_INFINITY).length, 0);
    assert.equal(lut('viridis', 0).length, 0);
    assert.equal(lut('viridis', -12).length, 0);
    assert.equal(lut('viridis', null as unknown as number).length, 0);
    assert.equal(lut('viridis', 1.9).length, 4);
    assert.equal(lut('viridis', 2.9).length, 8);
    assert.equal(lut('viridis', undefined).length, 256 * 4);
    // Clamped to MAX_LUT_ENTRIES (65536) instead of throwing OOM
    const huge = lut('grey', 1e9);
    assert.equal(huge.length, 65536 * 4);
    assert.equal(huge[3], 255);
    assert.equal(huge[huge.length - 1], 255);
  });

  it('guards hostile keys, symbols, numbers, and prototype keys without throwing', () => {
    const fallback = lut('tng_dusk', 256);
    const hostileObj = {
      toString() {
        throw new Error('toString must not be called');
      },
    };
    const badNames: unknown[] = [
      undefined,
      null,
      42,
      {},
      Symbol('cmap'),
      hostileObj,
      'toString',
      'constructor',
      '__proto__',
      'valueOf',
      'hasOwnProperty',
      'nonexistent_map',
    ];
    for (const bad of badNames) {
      assert.deepEqual(lut(bad as string, 256), fallback);
      const grad = cssGradient(bad as string, 5);
      assert.match(grad, /^linear-gradient\(90deg,/);
      assert.equal(grad.includes('NaN'), false);
    }
  });

  it('clamps cssGradient() stop counts and avoids NaN on all edge inputs', () => {
    assert.equal((cssGradient('plasma', Number.NaN).match(/rgb\(/g) ?? []).length, 9);
    assert.equal((cssGradient('plasma', Number.POSITIVE_INFINITY).match(/rgb\(/g) ?? []).length, 9);
    assert.equal((cssGradient('plasma', Number.NEGATIVE_INFINITY).match(/rgb\(/g) ?? []).length, 9);
    assert.equal((cssGradient('plasma', 0).match(/rgb\(/g) ?? []).length, 2);
    assert.equal((cssGradient('plasma', 1).match(/rgb\(/g) ?? []).length, 2);
    assert.equal((cssGradient('plasma', 1e9).match(/rgb\(/g) ?? []).length, 256);
    for (const name of [...NAMES, ...VEL_NAMES.signed, ...VEL_NAMES.unsigned, ...Object.keys(ALIASES)]) {
      const grad = cssGradient(name, 7);
      assert.equal(grad.includes('NaN'), false);
      assert.equal(grad.includes('undefined'), false);
      const table = lut(name, 16);
      for (let i = 0; i < table.length; i += 4) {
        assert.equal(table[i + 3], 255);
      }
    }
  });
});

describe('portals/shared/js/export3d.js hardening', () => {
  it('guards injectPngDpi against null, bad PNG signatures, and invalid DPI values', () => {
    assert.equal(injectPngDpi(null as unknown as Uint8Array, 400).length, 0);
    assert.equal(injectPngDpi(undefined as unknown as Uint8Array, 400).length, 0);
    const fakeSig = new Uint8Array(40);
    fakeSig.set([0x89, 0x50, 0x4e, 0x47, 0x00, 0x00, 0x00, 0x00]);
    assert.equal(injectPngDpi(fakeSig, 400).length, 40);

    const png = makeTinyPngBytes();
    for (const badDpi of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 0, -300]) {
      assert.deepEqual(injectPngDpi(png, badDpi), png);
    }

    const withDpi = injectPngDpi(png, 400);
    assert.equal(withDpi.length, png.length + 21);
    const dv = new DataView(withDpi.buffer, withDpi.byteOffset, withDpi.byteLength);
    assert.equal(dv.getUint32(41, false), Math.round(400 / 0.0254));
    assert.equal(dv.getUint32(50, false), crc32(withDpi, 37, 50));

    // Huge DPI clamps to uint32 max cleanly
    const hugeDpi = injectPngDpi(png, 1e15);
    const dvHuge = new DataView(hugeDpi.buffer, hugeDpi.byteOffset, hugeDpi.byteLength);
    assert.equal(dvHuge.getUint32(41, false), 0xffffffff);
  });

  it('guards layoutCMText, measureCMText, drawCMCanvas, drawCMPdf, drawCMSvg, and wrapCMText', () => {
    // Prototype-key commands must never crash SYM_MAP lookup
    for (const cmd of ['\\toString', '\\constructor', '\\__proto__', '\\hasOwnProperty', '\\valueOf']) {
      const laid = layoutCMText(cmd);
      assert.ok(Array.isArray(laid.glyphs));
    }
    const symLaid = layoutCMText('Δ σ μ φ γ ⟨ ⟩ ☉ ∝ ± × ° − *');
    assert.ok(symLaid.glyphs.length > 0);
    assert.ok(symLaid.glyphs.every((g: { d: string }) => typeof g.d === 'string' && g.d.length > 0));

    assert.equal(measureCMText('hello', Number.NaN), 0);
    assert.equal(measureCMText('hello', 0), 0);
    assert.equal(measureCMText('hello', -10), 0);

    assert.equal(drawCMCanvas(null, 'hi', 0, 0, 12), 0);
    const canvas = makeMockCanvas(64, 64);
    const ctx = (canvas.getContext as () => unknown)();
    assert.equal(drawCMCanvas(ctx, 'hi', Number.NaN, 0, 12), 0);
    assert.equal(drawCMCanvas(ctx, 'hi', 0, 0, -4), 0);
    assert.ok(drawCMCanvas(ctx, 'hi', 10, 10, 12, { rotateDeg: Number.NaN }) > 0);

    assert.equal(drawCMPdf(null, 'hi', 0, 0, 12), 0);
    const cmds: string[] = [];
    assert.equal(drawCMPdf(cmds, 'hi', 0, Number.POSITIVE_INFINITY, 12), 0);
    assert.ok(drawCMPdf(cmds, 'A', 10, 10, 10, { rgb: [2, -1, Number.NaN], rotateDeg: Number.NaN }) > 0);
    assert.ok(cmds.some((c) => c === '1.000 0.000 0.000 rg'));

    assert.equal(drawCMSvg('A', 0, 0, Number.NaN), '');
    assert.equal(drawCMSvg('A', 0, 0, 0), '');
    const hostileColor = `red"${GT}${makeScriptTag()}${LT}g x="`;
    const svgText = drawCMSvg('A', Number.NaN, Number.POSITIVE_INFINITY, 12, {
      color: hostileColor,
      rotateDeg: Number.NaN,
    });
    assert.equal(svgText.includes(`${LT}script`), false);
    assert.ok(svgText.includes('&lt;script'));
    assert.ok(svgText.includes('translate(0.00,0.00)'));

    assert.deepEqual(wrapCMText('', 10, 100), []);
    assert.deepEqual(wrapCMText('   \t  ', 10, 100), []);
    assert.deepEqual(wrapCMText('hello world', Number.NaN, 100), ['hello world']);
    assert.deepEqual(wrapCMText('hello world', 10, -5), ['hello world']);
    const wrapped = wrapCMText('alpha $a_1 b_2 c_3 d_4 e_5$ beta', 12, 40);
    assert.ok(wrapped.length >= 2);
    for (const ln of wrapped) {
      assert.equal((ln.match(/\$/g) ?? []).length % 2, 0);
    }
  });

  it('guards sceneMeta, formatGalaxyHeaderLines, buildFilename, buildDeepLink, getFieldTexInfo, and captions', () => {
    const metaNull = sceneMeta(null);
    assert.equal(metaNull.prefix, 'tng50');
    assert.equal(metaNull.R200c, 246.35);
    assert.equal(metaNull.z, 0);

    const metaBad = sceneMeta({
      app: {
        config: {
          galaxy: { redshift: Number.NaN, R200c_kpc: -50, subhalo_id: '42', snapshot: 's_1' },
          galaxies: { list: 'not-an-array' },
        },
      },
      frame: { R200c: Number.NaN },
      getSceneSnapshot: () => ({ layers: { dustLaw: 'toString' } }),
    });
    assert.equal(metaBad.z, 0);
    assert.equal(metaBad.R200c, 246.35);
    assert.equal(metaBad.dustLawName, 'SKIRT (THEMIS + Henyey-Greenstein scattering)');

    const hdr = formatGalaxyHeaderLines({ sim: 'TNG', snapshot: '9_9', noun: 'Subhalo', galId: '1', z: Number.NaN, R200c: Number.NaN });
    assert.ok(hdr.line1.includes('9\\_9'));
    assert.equal(hdr.line1.includes('NaN'), false);
    assert.equal(hdr.line2.includes('NaN'), false);

    assert.equal(buildFilename({ app: { config: { galaxy: { id: '///' } } }, species: '$$$', mode: '' }, -10, Number.NaN, '../../png'), 'tng50_galaxy_field_integral.png');
    assert.equal(buildFilename({ app: { config: { galaxy: { id: '///' } } }, species: '$$$', mode: '$$$' }, -10, Number.NaN, '../../png'), 'tng50_galaxy_field_mode.png');

    assert.ok(buildDeepLink(null).includes('#tab=3d'));
    const dlBad = buildDeepLink({
      getSceneSnapshot: () => ({
        camera: { position: 'bad', up: null, fov: Number.NaN },
        pivot: [Number.NaN, 0, 0],
      }),
    });
    assert.ok(dlBad.includes('cam=0,0,520,0,1,0'));
    assert.equal(dlBad.includes('pv='), false);

    for (const proto of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
      const f = getFieldTexInfo(proto, 'integral', proto, proto);
      assert.equal(f.math, `$${escLatex(proto)}$`);
      const fEmis = getFieldTexInfo('nH', 'emission', proto, proto);
      assert.ok(fEmis.math.includes('\\mathrm{H}\\alpha'));
      const fVel = getFieldTexInfo('sigmalos', 'volume', proto, proto);
      assert.ok(fVel.math.includes('\\sigma_{\\mathrm{LOS}}'));
    }
    assert.equal(getFieldTexInfo('custom_field', 'integral').math, '$custom\\_field$');

    assert.equal(buildLatexCaption(null).includes('NaN'), false);
    assert.equal(buildFigureVisualCaption(null).includes('NaN'), false);
    const figBlk = buildLatexFigureBlock(null, 'bad\n{name}.pdf');
    assert.ok(figBlk.includes('\\includegraphics[width=\\columnwidth]{badname.pdf}'));
    assert.equal(escLatex('a_b&c%d#e$f{g}h^i~j\\k'), 'a\\_b\\&c\\%d\\#e\\$f\\{g\\}h\\textasciicircum{}i\\textasciitilde{}j\\textbackslash{}k');
  });

  it('bounds getLegendInfo and getScaleInfo loops on extreme ranges and invalid inputs', () => {
    const legNull = getLegendInfo(null);
    assert.equal(legNull.stops.length, 128);
    assert.ok(legNull.ticks.length > 0);

    const legBadTf = getLegendInfo({
      tfOn: () => true,
      tfState: () => ({ win: [Number.NaN, 10] }),
      getSceneSnapshot: () => ({ species: 'nH', transfer: { lo: 14, hi: 20, cmap: 'viridis' } }),
    });
    assert.equal(legBadTf.lo, 14);
    assert.equal(legBadTf.hi, 20);
    assert.equal(legBadTf.stops.length, 128);

    const legHuge = getLegendInfo({
      getSceneSnapshot: () => ({ species: 'nH', transfer: { lo: -1e9, hi: 1e9, cmap: 'magma' } }),
    });
    assert.ok(legHuge.ticks.length > 0 && legHuge.ticks.length <= 64);
    assert.ok(legHuge.minorTicks.length <= 256);

    const legHugeVel = getLegendInfo({
      getSceneSnapshot: () => ({ species: 'vlos', transfer: { lo: -1e9, hi: 1e9, cmap: 'tng_vel' } }),
    });
    assert.ok(legHugeVel.ticks.length > 0 && legHugeVel.ticks.length <= 64);

    const legInverted = getLegendInfo({
      getSceneSnapshot: () => ({ species: 'nH', transfer: { lo: 20, hi: 10, cmap: 'viridis' } }),
    });
    assert.equal(legInverted.ticks.length, 0);
    assert.equal(legInverted.stops.length, 128);

    const scNull = getScaleInfo(null, -100, Number.NaN);
    assert.ok(Number.isFinite(scNull.fovW) && scNull.fovW > 0);
    assert.ok(Number.isFinite(scNull.barPx) && scNull.barPx > 0);

    const scExtreme = getScaleInfo(
      { camera: { position: { x: 0, y: 0, z: 1e12 }, fov: 180 }, controls: { target: { x: 0, y: 0, z: 0 } } },
      800,
      600,
    );
    assert.ok(Number.isFinite(scExtreme.fovH) && scExtreme.fovH > 0);
    assert.ok(scExtreme.xTicks.length <= 64);
    assert.ok(scExtreme.xMinor.length <= 256);
    assert.ok(scExtreme.yTicks.length <= 64);
    assert.ok(scExtreme.yMinor.length <= 256);
  });

  it('guards projectVisibleSightlines against bad dims, NaN points, and zero dz', () => {
    class Vec3 {
      x = 0;
      y = 0;
      z = 0;
      set(x: number, y: number, z: number) {
        this.x = x;
        this.y = y;
        this.z = z;
        return this;
      }
      applyMatrix4() {
        return this;
      }
      lerp(other: Vec3, t: number) {
        this.x += (other.x - this.x) * t;
        this.y += (other.y - this.y) * t;
        this.z += (other.z - this.z) * t;
        return this;
      }
    }
    const cam = {
      fov: 22,
      aspect: 1.5,
      near: 1,
      matrixWorldInverse: {},
      projectionMatrix: {},
      updateMatrixWorld() {},
      updateProjectionMatrix() {},
    };
    const viewer = {
      THREE: { Vector3: Vec3 },
      camera: cam,
      getSceneSnapshot: () => ({ linesMode: 'all' }),
      app: {
        entries: () => [
          null,
          { id: 'nan', p0: [Number.NaN, 0, -5], p1: [0, 0, -5] },
          { id: 'flat-front', p0: [0, 0, 0], p1: [1, 0, 0] },
          { id: 'ok', p0: [-0.2, 0, -5], p1: [0.2, 0, -5] },
          { id: 'clip-dz0', p0: [0, 0, 0.5], p1: [0, 0, -2] },
        ],
      },
    };
    assert.deepEqual(projectVisibleSightlines(null, 400, 400), []);
    assert.deepEqual(projectVisibleSightlines(viewer, 0, 400), []);
    assert.deepEqual(projectVisibleSightlines(viewer, Number.NaN, 400), []);
    const projected = projectVisibleSightlines(viewer, 400, 400);
    assert.equal(projected.length, 2);
    assert.equal(cam.aspect, 1.5);
  });

  it('disposes allocated WebGL render targets if render8Pass throws mid-allocation', async () => {
    const win = new Window();
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = win.document;
    let disposedCount = 0;
    try {
      class Vector2 {
        x = 0;
        y = 0;
        set(x: number, y: number) {
          this.x = x;
          this.y = y;
          return this;
        }
      }
      class Color {
        r = 0;
        g = 0;
        b = 0;
        clone() {
          const c = new Color();
          c.r = this.r;
          c.g = this.g;
          c.b = this.b;
          return c;
        }
        copy(other: Color) {
          this.r = other.r;
          this.g = other.g;
          this.b = other.b;
          return this;
        }
        set(r: number, g: number, b: number) {
          this.r = r;
          this.g = g;
          this.b = b;
          return this;
        }
      }
      const T = {
        HalfFloatType: 1,
        UnsignedByteType: 2,
        RGBAFormat: 3,
        NearestFilter: 4,
        GLSL3: 5,
        Color,
        Vector3: class {
          x = 0;
          y = 0;
          z = 0;
        },
        WebGLRenderTarget: class {
          texture = {};
          dispose() {
            disposedCount++;
          }
        },
        Scene: class {
          add() {}
        },
        OrthographicCamera: class {},
        ShaderMaterial: class {
          dispose() {
            disposedCount++;
          }
        },
        PlaneGeometry: class {
          constructor() {
            throw new Error('simulated geometry failure');
          }
        },
        Mesh: class {},
      };
      const viewer = {
        THREE: T,
        el: { clientWidth: 64, clientHeight: 64 },
        volScene: {},
        camera: { fov: 22, aspect: 1, position: { x: 0, y: 0, z: 100 }, updateProjectionMatrix() {} },
        renderer: {
          autoClear: true,
          getRenderTarget: () => null,
          setRenderTarget() {},
          setClearColor() {},
          getClearColor: (c: Color) => c,
          getClearAlpha: () => 1,
        },
        uniforms: {
          uPxAng: { value: 1 },
          uSpv: { value: 1 },
          uExact: { value: 0 },
          uSub: { value: new Vector2() },
          uAccW: { value: 1 },
          uBg: { value: new Color() },
        },
      };
      await assert.rejects(() => renderHighDPI(viewer, { scale: 1 }), /simulated geometry failure/);
      assert.equal(disposedCount, 3); // rt + readRT + blitMt disposed

      // Also verify PlaneGeometry is disposed if Mesh construction throws after PlaneGeometry succeeds
      disposedCount = 0;
      T.PlaneGeometry = class {
        dispose() {
          disposedCount++;
        }
      };
      T.Mesh = class {
        constructor() {
          throw new Error('simulated mesh failure');
        }
      };
      await assert.rejects(() => renderHighDPI(viewer, { scale: 1 }), /simulated mesh failure/);
      assert.equal(disposedCount, 4); // rt + readRT + blitMt + quadGeom disposed
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });

  it('hardens exportPNG, exportSVG, exportPDF, exportSpectraPublication, exportJSON, and exportHTML', async () => {
    const win = new Window();
    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = win.document;
    const origCreateElement = win.document.createElement.bind(win.document);
    let mockDataUrl = makeTinyPngDataUrl();
    let shortImg = false;
    (win.document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) => {
      if (tag === 'canvas') {
        return makeMockCanvas(64, 64, { noToBlob: true, dataUrl: mockDataUrl, shortImageData: shortImg });
      }
      return origCreateElement(tag);
    };

    try {
      // renderHighDPI rejects without document
      (globalThis as { document?: unknown }).document = undefined;
      await assert.rejects(() => renderHighDPI(null), /Document is unavailable/);
      (globalThis as { document?: unknown }).document = win.document;

      const viewer = {
        getDeepLink: () => 'javascript:alert(1)',
        getSceneSnapshot: () => ({
          species: 'nH',
          mode: 'integral',
          transfer: { lo: 13.5, hi: 21.5, cmap: 'viridis' },
          note: `${makeScriptTag('xss')}\u2028\u2029\x00bad`,
        }),
      };

      const fallback = await renderHighDPI(null, { scale: -2 });
      assert.equal(fallback.width, 1360);
      assert.equal(fallback.height, 1360);

      // exportPNG handles missing toBlob + invalid DPI + null opts
      const pngRes = await exportPNG(viewer, { dpi: Number.NaN, download: false });
      assert.equal(pngRes.dpi, 400);
      assert.ok(pngRes.blob instanceof Blob);

      // exportSVG sanitizes hostile dataUrl and escapes/strips illegal XML control chars in metadata
      mockDataUrl = `data:image/png;base64,AAA"${GT}${makeScriptTag()}`;
      const svgRes = await exportSVG(viewer, { download: false });
      assert.equal(svgRes.svg.includes(`${LT}script`), false);
      assert.equal(svgRes.svg.includes('\x00'), false);
      assert.ok(svgRes.svg.includes('href=""'));
      assert.ok(svgRes.svg.includes('&lt;script'));

      // exportHTML blocks javascript: and protocol-relative // hrefs, strips non-PNG img src, escapes JSON script content
      const htmlRes = await exportHTML(viewer, { download: false });
      assert.equal(htmlRes.html.includes('javascript:alert'), false);
      assert.ok(htmlRes.html.includes('href="#"'));
      assert.ok(htmlRes.html.includes('img src=""'));
      assert.equal(htmlRes.html.includes(makeScriptTag('xss')), false);
      const protoRelHtml = await exportHTML(
        {
          ...viewer,
          getDeepLink: () => '//evil.example/phish',
        },
        { download: false },
      );
      assert.equal(protoRelHtml.html.includes('//evil.example/phish'), false);
      assert.ok(protoRelHtml.html.includes('href="#"'));
      const sameOriginHtml = await exportHTML(
        {
          ...viewer,
          getDeepLink: () => '/portal?tab=3d',
        },
        { download: false },
      );
      assert.ok(sameOriginHtml.html.includes('href="/portal?tab=3d"'));
      const stateMatch = htmlRes.html.match(new RegExp(`${LT}script id="scene-state" type="application/json"${GT}([\\s\\S]*?)${LT}/script${GT}`));
      assert.ok(stateMatch);
      const parsedState = JSON.parse(stateMatch[1]) as { note: string };
      assert.ok(parsedState.note.includes(makeScriptTag('xss')));

      // exportPDF validates pixel buffer completeness
      mockDataUrl = makeTinyPngDataUrl();
      shortImg = true;
      await assert.rejects(() => exportPDF(viewer, { download: false }), /pixel buffer incomplete/);
      shortImg = false;
      const pdfRes = await exportPDF(viewer, { download: false });
      assert.ok(pdfRes.blob instanceof Blob);

      const jsonRes = exportJSON(viewer, null as unknown as Record<string, unknown>);
      assert.ok(jsonRes.json.includes('"version": 2'));

      // exportSpectraPublication guards null canvas, missing toBlob, and short PDF buffer
      await assert.rejects(() => exportSpectraPublication(null), /Spectra canvas is required/);
      const specPng = await exportSpectraPublication(
        makeMockCanvas(100, 80, { noToBlob: true }),
        { vLo: Number.NaN, vHi: Number.POSITIVE_INFINITY },
        'png',
      );
      assert.ok(specPng instanceof Blob);
      await assert.rejects(
        () => exportSpectraPublication(makeMockCanvas(100, 80, { shortImageData: true }), {}, 'pdf'),
        /pixel buffer incomplete/,
      );
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});

describe('portals/shared/js/unifiedTooltip.js & source hardening', () => {
  it('keeps standalone unifiedTooltip.js exports intact and byte-synced with source', async () => {
    const requiredExports = [
      'UnifiedTooltipController',
      'unifiedTooltip',
      'installUnifiedTooltip',
      'TooltipManager',
      'tooltipManager',
      'installTooltipManager',
      'parseTooltipPayload',
      'promoteNativeTitle',
      'promoteSubtreeTitles',
      'promoteAncestorTitles',
      'syncTooltipAriaLabel',
      'tipLinesHtml',
      'anchorPopupOpen',
      'menuOpenElsewhere',
      'tooltipSlots',
      'applyStandaloneTooltipSettings',
      'standaloneTooltipSettings',
    ];
    for (const name of requiredExports) {
      assert.ok(name in standaloneTooltip, `missing standalone export ${name}`);
    }
    const repoRoot = resolve(process.cwd(), '..');
    const standaloneSrc = readFileSync(resolve(repoRoot, 'portals/shared/js/unifiedTooltip.js'), 'utf8');
    assert.equal(standaloneSrc.includes('\u00b7'), false);
    assert.equal(standaloneSrc.includes('\u2022'), false);
    const generatorUrl = pathToFileURL(resolve(repoRoot, 'ui/scripts/build-standalone-tooltip.mjs')).href;
    const { generateStandaloneTooltipJs } = (await import(generatorUrl)) as {
      generateStandaloneTooltipJs: () => Promise<string>;
    };
    const generated = await generateStandaloneTooltipJs();
    assert.equal(standaloneSrc, generated);
  });

  it('guards null and non-element inputs across exported tooltip helpers', () => {
    assert.equal(promoteNativeTitle(null as unknown as Element), null);
    assert.doesNotThrow(() => syncTooltipAriaLabel(null as unknown as Element));
    assert.doesNotThrow(() => promoteSubtreeTitles(null as unknown as ParentNode));
    assert.doesNotThrow(() => promoteAncestorTitles(null));
    assert.equal(parseTooltipPayload(null as unknown as Element), null);
    assert.equal(anchorPopupOpen(null as unknown as Element), false);
    assert.equal(menuOpenElsewhere(null as unknown as Element), false);
    assert.equal(tipLinesHtml(null as unknown as string), '');
    assert.equal(tipLinesHtml(`alpha ${PIPE} beta`), 'alpha<br>beta');
  });

  it('neutralizes script-tag XSS payloads in both plain and math-formatted tooltips', () => {
    const payload = makeScriptTag('pwn()');
    const plainEscaped = tipLinesHtml(payload);
    assert.equal(plainEscaped.includes(`${LT}script`), false);
    assert.ok(plainEscaped.includes('&lt;script&gt;'));

    const mixedMath = tipLinesHtml(`H2 ${payload} ${PIPE} cm^-2`);
    assert.equal(mixedMath.includes(`${LT}script`), false);
    assert.ok(mixedMath.includes('<sub>2</sub>'));
    assert.ok(mixedMath.includes('&lt;script&gt;'));
  });

  it('survives throwing contains()/getClientRects(), rejects spoofed message events, and cleans up listeners', () => {
    const win = new Window();
    const doc = win.document;
    const prevWin = (globalThis as { window?: unknown }).window;
    const prevDoc = (globalThis as { document?: unknown }).document;
    const prevElem = (globalThis as { Element?: unknown }).Element;
    const prevMO = (globalThis as { MutationObserver?: unknown }).MutationObserver;

    const added = new Map<string, number>();
    const origDocAdd = doc.addEventListener.bind(doc) as (...args: unknown[]) => unknown;
    const origDocRem = doc.removeEventListener.bind(doc) as (...args: unknown[]) => unknown;
    (doc as unknown as { addEventListener: (...args: unknown[]) => unknown }).addEventListener = (
      type: unknown,
      ...rest: unknown[]
    ) => {
      const k = `doc:${String(type)}`;
      added.set(k, (added.get(k) ?? 0) + 1);
      return origDocAdd(type, ...rest);
    };
    (doc as unknown as { removeEventListener: (...args: unknown[]) => unknown }).removeEventListener = (
      type: unknown,
      ...rest: unknown[]
    ) => {
      const k = `doc:${String(type)}`;
      added.set(k, (added.get(k) ?? 0) - 1);
      return origDocRem(type, ...rest);
    };

    let disconnects = 0;
    (globalThis as { window?: unknown }).window = win;
    (globalThis as { document?: unknown }).document = doc;
    (globalThis as { Element?: unknown }).Element = win.Element;
    (globalThis as { MutationObserver?: unknown }).MutationObserver = class {
      observe() {
        throw new Error('observe blocked');
      }
      disconnect() {
        disconnects++;
      }
    };

    const prevSettings = settingsStore.get();
    const prevStandalone = standaloneTooltip.standaloneTooltipSettings.get();
    const ctrl = new standaloneTooltip.UnifiedTooltipController();
    try {
      standaloneTooltip.applyStandaloneTooltipSettings({ tooltipsEnabled: true, tooltipDelayMs: 0 });
      settingsStore.update({ tooltipsEnabled: true });
      ctrl.install();
      assert.equal(disconnects, 1);

      const btn = doc.createElement('button');
      btn.setAttribute('data-tooltip', 'Inspect halo');
      btn.textContent = 'Inspect';
      (btn as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => ({
        left: 20,
        top: 20,
        right: 100,
        bottom: 50,
        width: 80,
        height: 30,
        x: 20,
        y: 20,
        toJSON: () => ({}),
      });
      doc.body.appendChild(btn);

      // Show tooltip, then fire hostile message events with inherited `type` or Array payload
      btn.dispatchEvent(new win.Event('pointerover', { bubbles: true }));
      assert.equal(ctrl.isVisible(), true);

      const inheritedMsg = Object.create({ type: 'cgs-hide-tooltip' });
      win.dispatchEvent(Object.assign(new win.Event('message'), { data: inheritedMsg, origin: win.location.origin }));
      assert.equal(ctrl.isVisible(), true);
      win.dispatchEvent(Object.assign(new win.Event('message'), { data: ['cgs-hide-tooltip'], origin: win.location.origin }));
      assert.equal(ctrl.isVisible(), true);

      // Throwing contains() must not crash pointerout or scroll handlers
      const origContains = btn.contains.bind(btn);
      btn.contains = () => {
        throw new Error('cross-realm node');
      };
      assert.doesNotThrow(() => {
        btn.dispatchEvent(new win.Event('pointerout', { bubbles: true }));
        win.dispatchEvent(new win.Event('scroll'));
      });
      btn.contains = origContains;

      // Throwing getClientRects() on an expanded menu opener must not crash menuOpenElsewhere()
      const opener = doc.createElement('button');
      opener.setAttribute('aria-haspopup', 'menu');
      opener.setAttribute('aria-expanded', 'true');
      opener.getClientRects = () => {
        throw new Error('layout unavailable');
      };
      doc.body.appendChild(opener);
      assert.equal(standaloneTooltip.menuOpenElsewhere(btn as unknown as Element), true);

      // dispose() is idempotent and balances every doc listener
      ctrl.dispose();
      ctrl.dispose();
      for (const [key, count] of added) {
        assert.equal(count, 0, `listener imbalance for ${key}: ${count}`);
      }
    } finally {
      ctrl.dispose();
      standaloneTooltip.applyStandaloneTooltipSettings(prevStandalone);
      settingsStore.update(prevSettings);
      (globalThis as { window?: unknown }).window = prevWin;
      (globalThis as { document?: unknown }).document = prevDoc;
      (globalThis as { Element?: unknown }).Element = prevElem;
      (globalThis as { MutationObserver?: unknown }).MutationObserver = prevMO;
    }
  });

  it('isolates throwing standaloneTooltipSettings subscribers and rejects invalid delay values', () => {
    const prev = standaloneTooltipSettings.get();
    const received: number[] = [];
    const unsubBad = standaloneTooltipSettings.subscribe(() => {
      throw new Error('bad subscriber');
    });
    const unsubGood = standaloneTooltipSettings.subscribe((snap) => {
      received.push(snap.tooltipDelayMs);
    });
    try {
      applyStandaloneTooltipSettings({ tooltipDelayMs: Number.NaN });
      applyStandaloneTooltipSettings({ tooltipDelayMs: Number.POSITIVE_INFINITY });
      applyStandaloneTooltipSettings({ tooltipDelayMs: -1 });
      applyStandaloneTooltipSettings({ tooltipDelayMs: 10001 });
      assert.equal(received.length, 0);

      const nextDelay = prev.tooltipDelayMs === 123 ? 234 : 123;
      applyStandaloneTooltipSettings({ tooltipDelayMs: nextDelay });
      assert.deepEqual(received, [nextDelay]);

      // Inherited properties must be ignored
      const inheritedPatch = Object.create({ tooltipDelayMs: 555 });
      applyStandaloneTooltipSettings(inheritedPatch);
      assert.equal(standaloneTooltipSettings.get().tooltipDelayMs, nextDelay);
    } finally {
      unsubBad();
      unsubGood();
      applyStandaloneTooltipSettings(prev);
    }
  });
});
