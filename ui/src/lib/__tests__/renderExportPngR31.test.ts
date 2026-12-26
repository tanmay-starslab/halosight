import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { Window } from 'happy-dom';

import {
  buildLatexCaption,
  exportHTML,
  exportJSON,
  exportPDF,
  exportPNG,
  exportSVG,
  exportSpectraPublication,
  getPubLayout,
  injectPngDpi,
  layoutCMText,
  projectVisibleSightlines,
  renderHighDPI,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/export3d.js';
import {
  compositeStageOverlays,
  createStudioHostBridge,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/studioHostBridge.js';
import {
  createAstroSplatBackend,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/gaussianSplatWebGPU.js';
import { ExportModal } from '../../components/ExportModal';
import { crc32 } from '../../utils/binaryExport';

const REPO_ROOT = resolve(process.cwd(), '..');
const readRepo = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

function makeTinyPngBytes(): Uint8Array<ArrayBuffer> {
  // Minimal valid 1x1 PNG header + IHDR + IDAT + IEND for injectPngDpi/pHYs checks
  const raw = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
    0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
    0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ];
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  out.set(raw);
  return out;
}

function makeTinyPngDataUrl(): string {
  const bytes = makeTinyPngBytes();
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return `data:image/png;base64,${btoa(bin)}`;
}

function readPhysDpi(bytes: Uint8Array): { xPpm: number; yPpm: number; unit: number; crcValid: boolean } {
  assert.equal(bytes[0], 0x89);
  assert.equal(String.fromCharCode(bytes[37], bytes[38], bytes[39], bytes[40]), 'pHYs');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const xPpm = dv.getUint32(41, false);
  const yPpm = dv.getUint32(45, false);
  const unit = bytes[49];
  const storedCrc = dv.getUint32(50, false);
  const calcCrc = crc32(bytes, 37, 50);
  return { xPpm, yPpm, unit, crcValid: storedCrc === calcCrc };
}

interface CanvasOp {
  op: string;
  args: unknown[];
}

interface MockCanvas2DRecord {
  width: number;
  height: number;
  ops: CanvasOp[];
  fillStyleHistory: string[];
  globalOps: string[];
  globalAlphas: number[];
}

function makeMockCanvas(w = 400, h = 400, opts: {
  nullContext?: boolean;
  nullBlob?: boolean;
  dataUrl?: string;
  opsOut?: MockCanvas2DRecord;
} = {}) {
  const record: MockCanvas2DRecord = opts.opsOut ?? {
    width: w,
    height: h,
    ops: [],
    fillStyleHistory: [],
    globalOps: [],
    globalAlphas: [],
  };
  let curFill = '#000000';
  let curStroke = '#000000';
  let curAlpha = 1;
  let curCompOp = 'source-over';
  const stack: Array<{ fill: string; stroke: string; alpha: number; compOp: string }> = [];

  const ctx = opts.nullContext
    ? null
    : {
        get fillStyle() {
          return curFill;
        },
        set fillStyle(v: string) {
          curFill = v;
        },
        get strokeStyle() {
          return curStroke;
        },
        set strokeStyle(v: string) {
          curStroke = v;
        },
        get globalAlpha() {
          return curAlpha;
        },
        set globalAlpha(v: number) {
          curAlpha = v;
        },
        get globalCompositeOperation() {
          return curCompOp;
        },
        set globalCompositeOperation(v: string) {
          curCompOp = v;
        },
        lineWidth: 1,
        font: '',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        filter: 'none',
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'high',
        measureText(text: string) {
          return { width: String(text).length * 6 };
        },
        save() {
          stack.push({ fill: curFill, stroke: curStroke, alpha: curAlpha, compOp: curCompOp });
          record.ops.push({ op: 'save', args: [] });
        },
        restore() {
          const prev = stack.pop();
          if (prev) {
            curFill = prev.fill;
            curStroke = prev.stroke;
            curAlpha = prev.alpha;
            curCompOp = prev.compOp;
          }
          record.ops.push({ op: 'restore', args: [] });
        },
        beginPath() {
          record.ops.push({ op: 'beginPath', args: [] });
        },
        closePath() {},
        moveTo(x: number, y: number) {
          record.ops.push({ op: 'moveTo', args: [x, y] });
        },
        lineTo(x: number, y: number) {
          record.ops.push({ op: 'lineTo', args: [x, y] });
        },
        quadraticCurveTo() {},
        bezierCurveTo() {},
        arc() {},
        arcTo() {},
        rect() {},
        clip() {},
        fill() {},
        stroke() {},
        strokeRect() {},
        clearRect() {},
        setLineDash() {},
        translate() {},
        rotate() {},
        scale() {},
        fillText() {},
        fillRect(x: number, y: number, rw: number, rh: number) {
          record.fillStyleHistory.push(curFill);
          record.ops.push({ op: 'fillRect', args: [x, y, rw, rh, curFill] });
        },
        drawImage(...args: unknown[]) {
          record.globalOps.push(curCompOp);
          record.globalAlphas.push(curAlpha);
          record.ops.push({ op: 'drawImage', args });
        },
        createImageData(iw: number, ih: number) {
          return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
        },
        getImageData(_x: number, _y: number, iw: number, ih: number) {
          return { width: iw, height: ih, data: new Uint8ClampedArray(iw * ih * 4) };
        },
        putImageData(img: { width: number; height: number }) {
          record.ops.push({ op: 'putImageData', args: [img.width, img.height] });
        },
        createRadialGradient() {
          return { addColorStop() {} };
        },
      };

  const canvas = {
    width: w,
    height: h,
    clientWidth: w,
    clientHeight: h,
    style: { display: '', opacity: '', mixBlendMode: '' },
    dataset: {} as Record<string, string>,
    hidden: false,
    classList: {
      contains: () => true,
      add() {},
      remove() {},
      toggle() {
        return false;
      },
    },
    getContext: (kind: string) => (kind === '2d' ? ctx : null),
    toDataURL: () => opts.dataUrl ?? makeTinyPngDataUrl(),
    toBlob: (cb: (b: Blob | null) => void, type?: string) => {
      if (opts.nullBlob) {
        cb(null);
      } else {
        cb(new Blob([makeTinyPngBytes()], { type: type ?? 'image/png' }));
      }
    },
  };
  return { canvas, record };
}

function makeExportThreeMock() {
  class Vector2 {
    x: number;
    y: number;
    constructor(x = 0, y = 0) {
      this.x = x;
      this.y = y;
    }
    set(x: number, y: number) {
      this.x = x;
      this.y = y;
      return this;
    }
    clone() {
      return new Vector2(this.x, this.y);
    }
  }
  class Vector3 {
    x: number;
    y: number;
    z: number;
    constructor(x = 0, y = 0, z = 0) {
      this.x = x;
      this.y = y;
      this.z = z;
    }
    set(x: number, y: number, z: number) {
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    copy(v: Vector3) {
      this.x = v.x;
      this.y = v.y;
      this.z = v.z;
      return this;
    }
    clone() {
      return new Vector3(this.x, this.y, this.z);
    }
    sub(v: Vector3) {
      return new Vector3(this.x - v.x, this.y - v.y, this.z - v.z);
    }
    lerp(v: Vector3, t: number) {
      this.x += (v.x - this.x) * t;
      this.y += (v.y - this.y) * t;
      this.z += (v.z - this.z) * t;
      return this;
    }
    applyMatrix4(mat: { apply?: (v: Vector3) => Vector3 }) {
      if (typeof mat?.apply === 'function') {
        this.copy(mat.apply(this));
      }
      return this;
    }
  }
  class Color {
    r = 0;
    g = 0;
    b = 0;
    constructor(r?: number | string, g?: number, b?: number) {
      if (typeof r === 'number' && g === undefined) {
        this.r = ((r >> 16) & 255) / 255;
        this.g = ((r >> 8) & 255) / 255;
        this.b = (r & 255) / 255;
      } else if (typeof r === 'number' && typeof g === 'number' && typeof b === 'number') {
        this.r = r;
        this.g = g;
        this.b = b;
      }
    }
    set(r: number, g: number, b: number) {
      this.r = r;
      this.g = g;
      this.b = b;
      return this;
    }
    copy(c: Color) {
      this.r = c.r;
      this.g = c.g;
      this.b = c.b;
      return this;
    }
    clone() {
      return new Color(this.r, this.g, this.b);
    }
  }
  class PerspectiveCamera {
    fov: number;
    aspect: number;
    near: number;
    far: number;
    position = new Vector3(0, 0, 520);
    up = new Vector3(0, 1, 0);
    matrixWorldInverse = {
      apply: (v: Vector3) => v.sub(this.position),
    };
    projectionMatrix = {
      apply: (v: Vector3) => {
        const f = 1 / Math.tan((this.fov * Math.PI) / 360);
        const z = -v.z || 1;
        return new Vector3((v.x * f) / (this.aspect * z), (v.y * f) / z, 0);
      },
    };
    constructor(fov = 22, aspect = 1, near = 0.5, far = 20000) {
      this.fov = fov;
      this.aspect = aspect;
      this.near = near;
      this.far = far;
    }
    updateMatrixWorld() {}
    updateProjectionMatrix() {}
  }
  class OrthographicCamera {
    left: number;
    right: number;
    top: number;
    bottom: number;
    near: number;
    far: number;
    zoom = 1;
    isOrthographicCamera = true;
    position = new Vector3(0, 0, 520);
    matrixWorldInverse = {
      apply: (v: Vector3) => v.sub(this.position),
    };
    projectionMatrix = {
      apply: (v: Vector3) => new Vector3(v.x / Math.max(1, this.right), v.y / Math.max(1, this.top), 0),
    };
    constructor(l = -100, r = 100, t = 100, b = -100, near = -20000, far = 20000) {
      this.left = l;
      this.right = r;
      this.top = t;
      this.bottom = b;
      this.near = near;
      this.far = far;
    }
    updateMatrixWorld() {}
    updateProjectionMatrix() {}
  }
  class Scene {
    children: Array<{ visible: boolean }> = [];
    add() {}
  }
  class WebGLRenderTarget {
    width: number;
    height: number;
    opts: Record<string, unknown>;
    disposed = false;
    texture = { isRenderTargetTexture: true };
    constructor(w: number, h: number, opts: Record<string, unknown> = {}) {
      this.width = w;
      this.height = h;
      this.opts = opts;
    }
    dispose() {
      this.disposed = true;
    }
  }
  class ShaderMaterial {
    uniforms: Record<string, { value: unknown }>;
    disposed = false;
    constructor(cfg: { uniforms?: Record<string, { value: unknown }> } = {}) {
      this.uniforms = cfg.uniforms ?? {};
    }
    dispose() {
      this.disposed = true;
    }
  }
  class PlaneGeometry {
    dispose() {}
  }
  class Mesh {
    geometry: PlaneGeometry;
    material: ShaderMaterial;
    constructor(g: PlaneGeometry, m: ShaderMaterial) {
      this.geometry = g;
      this.material = m;
    }
  }
  return {
    Vector2,
    Vector3,
    Color,
    PerspectiveCamera,
    OrthographicCamera,
    Scene,
    WebGLRenderTarget,
    ShaderMaterial,
    PlaneGeometry,
    Mesh,
    HalfFloatType: 1,
    UnsignedByteType: 2,
    RGBAFormat: 3,
    NearestFilter: 4,
    GLSL3: '300 es',
  };
}

describe('R31 render.export.png fixes & behavioral coverage', () => {
  it('Finding 1: all 4 portal WebGLRenderers and gaussianSplatWebGPU WebGL2 fallback set preserveDrawingBuffer: true', async () => {
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const src = readRepo(`portals/${portal}/js/viewer3d.js`);
      assert.match(
        src,
        /new\s+T\.WebGLRenderer\s*\(\s*\{[^}]*preserveDrawingBuffer:\s*true/,
        `portals/${portal}/js/viewer3d.js must enable preserveDrawingBuffer: true`,
      );
      if (portal === 'cgm') {
        assert.match(
          src,
          /getPostFxState/,
          `portals/${portal}/js/viewer3d.js must expose Post-FX state`,
        );
      }
    }

    const compatSrc = readRepo('portals/cgm/js/renderStudioCompat.js');
    assert.match(compatSrc, /blitMat,\s*getPostFxState:/);

    const seenContextAttrs: Array<{ path: string; attrs: unknown }> = [];
    const primaryCanvas = {
      width: 320,
      height: 240,
      getContext(kind: string, attrs?: unknown) {
        if (kind === 'webgpu') return null;
        if (kind === 'webgl2') {
          seenContextAttrs.push({ path: 'direct', attrs });
          return null; // force fallback canvas branch too
        }
        return null;
      },
      ownerDocument: {
        createElement() {
          return {
            width: 0,
            height: 0,
            style: { cssText: '' },
            getContext(kind: string, attrs?: unknown) {
              if (kind === 'webgl2') {
                seenContextAttrs.push({ path: 'fallback', attrs });
              }
              return null;
            },
          };
        },
      },
    };
    await createAstroSplatBackend({
      canvas: primaryCanvas,
      preferWebGPU: false,
    }).catch(() => null);
    assert.equal(seenContextAttrs.length, 2);
    assert.deepEqual(seenContextAttrs[0].attrs, { preserveDrawingBuffer: true });
    assert.deepEqual(seenContextAttrs[1].attrs, { preserveDrawingBuffer: true });
  });

  it('Finding 1: capture3dFrameToParent & cgs-export-png call drawNow() and composite WebGPU, Astro-3DGS, and Voronoi overlays', async () => {
    const unifiedHtml = readRepo('portals/unified3d/index.html');
    assert.match(unifiedHtml, /import\s*\{[^}]*compositeStageOverlays[^}]*\}\s*from\s*"\/portals\/shared\/js\/studioHostBridge\.js"/);
    assert.match(unifiedHtml, /capture3dFrameToParent[\s\S]*?compositeStageOverlays\(/);
    const captureFn = unifiedHtml.slice(unifiedHtml.indexOf('function capture3dFrameToParent'), unifiedHtml.indexOf('function bindViewerObservers'));
    assert.match(captureFn, /const canvas = liveViewerCanvas\(viewer\);/, 'only the viewer\'s own live canvas is the 3D view');
    assert.match(captureFn, /view: frameView\(viewer, capCanvas !== baked\)/, 'the frame says what it shows');
    assert.match(unifiedHtml, /msg\.type === "cgs-export-png"[\s\S]*?compositeStageOverlays\(/);

    const oldDoc = (globalThis as { document?: unknown }).document;
    const win = new Window();
    (globalThis as { document?: unknown }).document = win.document;

    try {
      const createdRecords: MockCanvas2DRecord[] = [];
      const clickedDownloads: Array<{ href: string; download: string }> = [];
      const origCreate = win.document.createElement.bind(win.document);
      (win.document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) => {
        if (tag === 'canvas') {
          const { canvas, record } = makeMockCanvas(400, 300);
          createdRecords.push(record);
          return canvas;
        }
        if (tag === 'a') {
          const anchor = {
            href: '',
            download: '',
            click() {
              clickedDownloads.push({ href: anchor.href, download: anchor.download });
            },
          };
          return anchor;
        }
        return origCreate(tag);
      };

      const baseCanvas = makeMockCanvas(400, 300, {
        dataUrl: `data:image/png;base64,${'B'.repeat(5000)}`, // > 4096 bytes!
      }).canvas;
      const wgpuCanvas = makeMockCanvas(400, 300).canvas;
      wgpuCanvas.style.mixBlendMode = 'screen';
      wgpuCanvas.style.opacity = '0.42';
      const splatCanvas = makeMockCanvas(400, 300).canvas;
      splatCanvas.dataset.splatActive = 'true';
      splatCanvas.style.mixBlendMode = 'screen';
      const voronoiCanvas = makeMockCanvas(400, 300).canvas;

      const stageEl = {
        querySelector(sel: string) {
          if (sel === '#v3d-webgpu-canvas') return wgpuCanvas;
          if (sel === '#v3d-astro-splat-canvas') return splatCanvas;
          if (sel === '#v3d-voronoi-overlay') return voronoiCanvas;
          return baseCanvas;
        },
      };

      let drawNowCalls = 0;
      let webgpuRenderNowCalls = 0;
      let splatRenderNowCalls = 0;
      const sent: Array<Record<string, unknown>> = [];

      const bridge = createStudioHostBridge({
        getViewer: () => ({
          canvas: baseCanvas,
          drawNow() {
            drawNowCalls++;
          },
          compositePostFxToCanvas: (c: unknown) => c,
          uniforms: { uWin: { value: { x: 14, y: 20 } } },
        }),
        getStageEl: () => stageEl,
        getWebGpuController: () => ({
          getMode: () => 'webgpu',
          getCanvas: () => wgpuCanvas,
          renderNow: () => {
            webgpuRenderNowCalls++;
          },
        }),
        getAstroSplatController: () => ({
          isActive: () => true,
          getCanvas: () => splatCanvas,
          renderNow: () => {
            splatRenderNowCalls++;
          },
        }),
        getVoronoiOpacity: () => 0.75,
        postToParent: (msg: Record<string, unknown>) => sent.push(msg),
        isCancelled: () => false,
      });

      bridge.handleStudioMessage({ type: 'cgs:capture-frame', requestId: 'cap-1' });
      await new Promise((r) => setTimeout(r, 20));

      assert.equal(drawNowCalls, 1, 'capture3dFrameToParent must invoke drawNow() even when PNG > 4096 bytes');
      assert.equal(webgpuRenderNowCalls, 1, 'capture3dFrameToParent must invoke webgpuCtrl.renderNow() synchronously');
      assert.equal(splatRenderNowCalls, 1, 'capture3dFrameToParent must invoke astroSplatCtrl.renderNow() synchronously');
      const compRec = createdRecords[0];
      assert.ok(compRec, 'must allocate composite canvas when overlays are active');
      const drawnSources = compRec.ops.filter((o) => o.op === 'drawImage').map((o) => o.args[0]);
      assert.deepEqual(
        drawnSources,
        [baseCanvas, wgpuCanvas, splatCanvas, voronoiCanvas],
        'composite canvas must draw base, WebGPU, Astro-3DGS, and Voronoi layers in order',
      );
      assert.equal(compRec.globalOps[1], 'screen');
      assert.ok(Math.abs(compRec.globalAlphas[1] - 0.42) < 1e-6);
      assert.ok(Math.abs(compRec.globalAlphas[3] - 0.75) < 1e-6);
      assert.equal(sent.find((m) => m.type === 'cgs:capture-frame-result')?.requestId, 'cap-1');

      // Also exercise cgs-export-png path
      bridge.handleStudioMessage({ type: 'cgs-export-png' });
      assert.equal(drawNowCalls, 2);
      assert.equal(webgpuRenderNowCalls, 2);
      assert.equal(splatRenderNowCalls, 2);
      assert.equal(clickedDownloads.length, 1);
      assert.ok(clickedDownloads[0].download.endsWith('.png'));

      // Verify compositeStageOverlays skips hidden overlays cleanly
      wgpuCanvas.hidden = true;
      splatCanvas.hidden = true;
      voronoiCanvas.classList = {
        contains: () => false,
        add() {},
        remove() {},
        toggle: () => false,
      };
      const noOverlayResult = compositeStageOverlays(baseCanvas, { stageEl });
      assert.equal(noOverlayResult, baseCanvas);
    } finally {
      (globalThis as { document?: unknown }).document = oldDoc;
      win.close();
    }
  });

  it('Finding 2: export3d renders square 1:1 on non-square 800x500 viewports, invokes blitMat, preserves transparent BG & uFrame/backdrop, and escapes LaTeX', async () => {
    const T = makeExportThreeMock();
    const oldDoc = (globalThis as { document?: unknown }).document;
    const oldUrl = (globalThis as { URL?: unknown }).URL;
    const win = new Window();
    (globalThis as { document?: unknown }).document = win.document;

    const canvasRecords: MockCanvas2DRecord[] = [];
    const createdBlobs: Blob[] = [];
    (globalThis as { URL?: unknown }).URL = {
      createObjectURL(blob: Blob) {
        createdBlobs.push(blob);
        return 'blob:mock';
      },
      revokeObjectURL() {},
    };

    try {
      const origCreate = win.document.createElement.bind(win.document);
      (win.document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) => {
        if (tag === 'canvas') {
          const { canvas, record } = makeMockCanvas(800, 500);
          canvasRecords.push(record);
          return canvas;
        }
        return origCreate(tag);
      };

      const perspCam = new T.PerspectiveCamera(22, 800 / 500, 0.5, 20000);
      perspCam.position.set(0, 0, 520);

      const U = {
        uBg: { value: new T.Color(244 / 255, 243 / 255, 238 / 255) },
        uExact: { value: 0 },
        uSpv: { value: 1 },
        uPxAng: { value: 0 },
        uSub: { value: new T.Vector2(0, 0) },
        uAccW: { value: 1 },
        uFrame: { value: 77 },
      };

      const origAccTex = { isOrigAcc: true };
      const blitMat = new T.ShaderMaterial({
        uniforms: {
          uTex: { value: origAccTex },
          uExposure: { value: 1.5 },
          uContrast: { value: 1.1 },
          uSaturation: { value: 1.0 },
          uToneMode: { value: 1 }, // Reinhard
          uBloomStr: { value: 0.25 },
          uBloomThr: { value: 0.7 },
          uTexel: { value: new T.Vector2(1 / 800, 1 / 500) },
        },
      });

      const createdRTs: Array<{ width: number; height: number; opts: Record<string, unknown>; disposed: boolean }> = [];
      const OrigRT = T.WebGLRenderTarget;
      (T as unknown as { WebGLRenderTarget: typeof OrigRT }).WebGLRenderTarget = class extends OrigRT {
        constructor(w: number, h: number, opts: Record<string, unknown> = {}) {
          super(w, h, opts);
          createdRTs.push(this);
        }
      };

      const renderCalls: Array<{
        hasBlitMat: boolean;
        blitTexIsRt: boolean;
        rtDepthBuffer: unknown;
        sceneIsOverlay: boolean;
        uBg: [number, number, number];
      }> = [];
      let curRT: { opts?: Record<string, unknown> } | null = null;
      let curClearColor = new T.Color(244 / 255, 243 / 255, 238 / 255);
      const volScene = new T.Scene();
      const overlayScene = new T.Scene();
      overlayScene.children = [{ visible: true }, { visible: true }, { visible: true }];

      const viewer = {
        THREE: T,
        el: { clientWidth: 800, clientHeight: 500 },
        canvas: { clientWidth: 800, clientHeight: 500, width: 800, height: 500 },
        camera: perspCam,
        controls: { target: new T.Vector3(0, 0, 0) },
        volScene,
        scene: overlayScene,
        uniforms: U,
        blitMat,
        species: 'nH',
        mode: 'integral',
        getPostFxState: () => ({ backdrop: 'paper-light', exposure: 1.5, toneMapping: 'reinhard' }),
        app: {
          config: {
            galaxy: { sim: 'SIM_A&B%1', subhalo_id: 'gal_42#x$y{z}', redshift: 0.5, R200c_kpc: 200 },
          },
          getState: () => ({ id: 'ray_1&2' }),
          entries: () => [
            {
              id: 'ray_1&2',
              p0: [40, 0, 0],
              p1: [40, 50, 0],
              b_kpc: 40,
            },
          ],
        },
        getSceneSnapshot: () => ({
          species: 'nH',
          mode: 'integral',
          linesMode: 'selected',
          selectedSightline: 'ray_1&2',
          transfer: { lo: 13.5, hi: 21.5, cmap: 'tng_dusk' },
          camera: { position: [0, 0, 520], target: [0, 0, 0], up: [0, 1, 0], fov: 22 },
        }),
        renderer: {
          extensions: { has: () => true },
          getRenderTarget: () => null,
          setRenderTarget(rt: { opts?: Record<string, unknown> } | null) {
            curRT = rt;
          },
          getClearColor(out: InstanceType<typeof T.Color>) {
            return out.copy(curClearColor);
          },
          getClearAlpha: () => 1,
          setClearColor(c: InstanceType<typeof T.Color>) {
            curClearColor = c.clone();
          },
          clear() {},
          clearDepth() {},
          autoClear: true,
          render(sc: unknown) {
            const isBlit =
              sc !== volScene &&
              sc !== overlayScene;
            renderCalls.push({
              hasBlitMat: isBlit && blitMat.uniforms.uTex.value !== origAccTex,
              blitTexIsRt: blitMat.uniforms.uTex.value !== origAccTex,
              rtDepthBuffer: curRT?.opts?.depthBuffer,
              sceneIsOverlay: sc === overlayScene,
              uBg: [U.uBg.value.r, U.uBg.value.g, U.uBg.value.b],
            });
          },
          readRenderTargetPixels(_rt: unknown, _x: number, _y: number, w: number, h: number, buf: Uint8Array) {
            // Fill uniform background in transparent test or non-zero in normal test
            for (let i = 0; i < w * h * 4; i += 4) {
              buf[i] = 10;
              buf[i + 1] = 20;
              buf[i + 2] = 30;
              buf[i + 3] = 255;
            }
          },
        },
        drawNow() {},
      };

      // 1. exportPNG on 800x500 viewport produces 1:1 square volRender (1600x1600), invokes blitMat, preserves uFrame & paper-light backdrop
      const pngRes = await exportPNG(viewer, { scale: 2, dpi: 300, download: true });
      assert.equal(pngRes.width, pngRes.height, 'exportPNG must render 1:1 square stage matching pubplot frame');
      assert.equal(pngRes.width, 1600);
      assert.equal(U.uFrame.value, 77, 'renderHighDPI must restore U.uFrame.value');
      assert.ok(Math.abs(U.uBg.value.r - 244 / 255) < 1e-6, 'renderHighDPI must restore paper-light uBg');
      assert.ok(Math.abs(curClearColor.r - 244 / 255) < 1e-6, 'renderHighDPI must restore paper-light clearColor');
      assert.equal(blitMat.disposed, false, 'renderHighDPI must never dispose viewer.blitMat');
      assert.equal(blitMat.uniforms.uTex.value, origAccTex, 'renderHighDPI must restore blitMat.uniforms.uTex');
      assert.ok(renderCalls.some((c) => c.hasBlitMat && c.rtDepthBuffer === true), 'must blit through viewer.blitMat into depth-enabled readRT');
      assert.ok(renderCalls.some((c) => c.sceneIsOverlay && c.rtDepthBuffer === true), 'must render viewer.scene into depth-enabled readRT');
      assert.ok(renderCalls.some((c) => Math.abs(c.uBg[0] - 244 / 255) < 1e-4), 'must render with paper-light backdrop');

      // Check pHYs 300 DPI metadata on exported PNG Blob + direct injectPngDpi(400)
      const pngBytes = new Uint8Array(await pngRes.blob.arrayBuffer());
      const phys300 = readPhysDpi(pngBytes);
      assert.equal(phys300.xPpm, Math.round(300 / 0.0254));
      assert.equal(phys300.crcValid, true);
      const directPhys400 = readPhysDpi(injectPngDpi(makeTinyPngBytes(), 400));
      assert.equal(directPhys400.xPpm, Math.round(400 / 0.0254));
      assert.equal(directPhys400.crcValid, true);

      // 2. Transparent exportPNG must NOT paint opaque BG_HEX over (fx, fy, fw, fh)
      canvasRecords.length = 0;
      const transpRes = await exportPNG(viewer, { scale: 1, dpi: 300, background: 'transparent', download: false });
      assert.equal(transpRes.width, transpRes.height);
      const figRec = canvasRecords[canvasRecords.length - 1];
      assert.equal(figRec.fillStyleHistory.includes('#05070b'), false, 'transparent exportPNG must not fill plot frame with #05070b');

      // 3. Transparent alpha extraction under Reinhard toneMapping (uToneMode = 1 => bgW = 0.5, bgB = 0)
      const bgAlphaBytes: number[] = [];
      let passNum = 0;
      const origRead = viewer.renderer.readRenderTargetPixels;
      viewer.renderer.readRenderTargetPixels = (_rt: unknown, _x: number, _y: number, w: number, h: number, buf: Uint8Array) => {
        passNum++;
        const v = passNum % 2 === 1 ? 0 : 128; // Reinhard maps 1.0 -> 0.5 (~128)
        for (let i = 0; i < w * h * 4; i += 4) {
          buf[i] = v;
          buf[i + 1] = v;
          buf[i + 2] = v;
          buf[i + 3] = 255;
        }
      };
      const transpAlphaRender = await renderHighDPI(viewer, { scale: 1, aspect: 1, background: 'transparent', sceneLines: false });
      const alphaRec = canvasRecords[canvasRecords.length - 1];
      assert.ok(alphaRec.ops.some((o) => o.op === 'putImageData'));
      assert.equal(transpAlphaRender.width, transpAlphaRender.height);
      bgAlphaBytes.push(transpAlphaRender.width);
      viewer.renderer.readRenderTargetPixels = origRead;

      // 4. exportSVG aligns sightlines to 1:1 aspect, avoids slice cropping, and omits opaque rect when transparent
      const L = getPubLayout(viewer, {});
      const projectedSquare = projectVisibleSightlines(viewer, L.fw, L.fh);
      assert.equal(projectedSquare.length, 1);
      assert.equal(perspCam.aspect, 800 / 500, 'projectVisibleSightlines must restore cam.aspect');
      const svgRes = await exportSVG(viewer, { scale: 1, background: 'transparent', download: false });
      assert.ok(!svgRes.svg.includes('preserveAspectRatio="xMidYMid slice"'));
      assert.ok(svgRes.svg.includes('preserveAspectRatio="xMidYMid meet"'));
      assert.ok(!svgRes.svg.includes('<rect x="68" y="44" width="356" height="356" fill="#05070b"/>'));

      // 5. exportPDF & exportHTML & exportJSON succeed end-to-end
      const pdfRes = await exportPDF(viewer, { scale: 1, download: false });
      assert.ok(new TextDecoder().decode(pdfRes.bytes).startsWith('%PDF-1.4'));
      assert.equal(pdfRes.width, pdfRes.height);

      const htmlRes = await exportHTML(viewer, { scale: 1, download: false });
      assert.ok(htmlRes.html.includes('Publication 3D CGM figure'));

      const jsonRes = exportJSON(viewer, { download: false });
      assert.ok(jsonRes.json.includes('"version": 2'));

      // 6. LaTeX escaping in buildLatexCaption and layoutCMText round-trip
      const texCap = buildLatexCaption(viewer);
      assert.ok(texCap.includes('SIM\\_A\\&B\\%1'));
      assert.ok(texCap.includes('gal\\_42\\#x\\$y\\{z\\}'));
      assert.ok(texCap.includes('ray\\_1\\&2'));
      const cm = layoutCMText('SIM\\_A\\_B');
      assert.equal(cm.glyphs.length, 7);
      const cmEsc = layoutCMText('SIM\\_A\\&B\\%1\\#x\\$y\\{z\\}');
      assert.ok(cmEsc.widthEm > 0);

      // 7. exportSpectraPublication PNG (including toBlob null fallback) & PDF
      const specCanvas = makeMockCanvas(600, 400).canvas;
      const specPngBlob = await exportSpectraPublication(
        specCanvas,
        { sim: 'SIM_1&2', galId: 'gal_99%a', sightlineId: 'ray#3$b' },
        'png',
      );
      assert.equal(specPngBlob.type, 'image/png');
      const specNullBlob = await exportSpectraPublication(
        makeMockCanvas(600, 400, { nullBlob: true }).canvas,
        { sim: 'TNG50-1', galId: 'g_1', sightlineId: 'r_1' },
        'png',
      );
      const specFallbackBytes = new Uint8Array(await specNullBlob.arrayBuffer());
      assert.equal(readPhysDpi(specFallbackBytes).xPpm, Math.round(400 / 0.0254));
      const specPdfBlob = await exportSpectraPublication(specCanvas, { sim: 'TNG50-1', galId: 'g_1' }, 'pdf');
      assert.equal(specPdfBlob.type, 'application/pdf');

      // 8. Null getContext('2d') guards
      const prevCreate = win.document.createElement;
      (win.document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) =>
        tag === 'canvas' ? makeMockCanvas(100, 100, { nullContext: true }).canvas : prevCreate(tag);
      await assert.rejects(() => exportPNG(viewer, { scale: 1, download: false }), /2D canvas context unavailable/);
    } finally {
      (globalThis as { document?: unknown }).document = oldDoc;
      (globalThis as { URL?: unknown }).URL = oldUrl;
      win.close();
    }
  });

  it('Finding 3 & 4: ExportModal enforces WAI-ARIA tabpanel/roving tabindex, post-dispose open() guard, mid-export cancellation, and DPI on toBlob null fallback', async () => {
    const win = new Window({ url: 'http://localhost/' });
    const g = globalThis as Record<string, unknown>;
    const saved = {
      window: g.window,
      document: g.document,
      HTMLElement: g.HTMLElement,
      HTMLButtonElement: g.HTMLButtonElement,
      HTMLCanvasElement: g.HTMLCanvasElement,
      HTMLImageElement: g.HTMLImageElement,
      Element: g.Element,
      Image: g.Image,
      URL: g.URL,
      requestAnimationFrame: g.requestAnimationFrame,
      cancelAnimationFrame: g.cancelAnimationFrame,
    };

    const downloadedBlobs: Array<{ blob: Blob; filename: string }> = [];
    let nullBlobMode = false;

    class MockImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      width = 400;
      height = 300;
      naturalWidth = 400;
      naturalHeight = 300;
      set src(_val: string) {
        queueMicrotask(() => this.onload?.());
      }
    }

    g.window = win;
    g.document = win.document;
    g.HTMLElement = win.HTMLElement;
    g.HTMLButtonElement = win.HTMLButtonElement;
    g.HTMLCanvasElement = win.HTMLCanvasElement;
    g.HTMLImageElement = MockImage;
    g.Element = win.Element;
    g.Image = MockImage;
    g.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
    g.cancelAnimationFrame = (id: number) => clearTimeout(id);
    g.URL = {
      createObjectURL(blob: Blob) {
        (blob as Blob & { __tracked?: boolean }).__tracked = true;
        return 'blob:export-modal-test';
      },
      revokeObjectURL() {},
    };

    const origCreateElement = win.document.createElement.bind(win.document);
    (win.document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) => {
      const el = origCreateElement(tag) as unknown as HTMLElement;
      if (tag.toLowerCase() === 'canvas') {
        const mock = makeMockCanvas(1400, 820, { nullBlob: nullBlobMode });
        Object.defineProperty(el, 'getContext', { value: mock.canvas.getContext, configurable: true });
        Object.defineProperty(el, 'toDataURL', { value: mock.canvas.toDataURL, configurable: true });
        Object.defineProperty(el, 'toBlob', {
          value: (cb: (b: Blob | null) => void, type?: string) => {
            if (nullBlobMode) cb(null);
            else cb(new Blob([makeTinyPngBytes()], { type: type ?? 'image/png' }));
          },
          configurable: true,
        });
      } else if (tag.toLowerCase() === 'a') {
        Object.defineProperty(el, 'click', {
          value: () => {
            downloadedBlobs.push({
              blob: new Blob([makeTinyPngBytes()], { type: 'image/png' }),
              filename: (el as HTMLAnchorElement).download,
            });
          },
          configurable: true,
        });
      }
      return el;
    };

    // Intercept Blob creation via URL.createObjectURL to inspect exact bytes passed to triggerBlobDownload
    const capturedObjectUrls: Blob[] = [];
    (g.URL as { createObjectURL: (b: Blob) => string }).createObjectURL = (blob: Blob) => {
      capturedObjectUrls.push(blob);
      return 'blob:export-modal-test';
    };

    try {
      let captureCalls = 0;
      let rightThemeCalls: Array<string | undefined> = [];
      let pendingCaptureResolve: ((v: string | null) => void) | null = null;
      let holdCapture = false;

      const modal = new ExportModal({
        getContext: () => ({
          scale: 'CGM',
          galaxyLabel: 'Subhalo 488530',
          suite: 'TNG50-1',
          bKpc: 45,
          rVirKpc: 246,
          redshift: 0,
          activeTab: 'spectra',
          theme: 'dark',
          capture3dDataUrl: () => {
            captureCalls++;
            if (holdCapture) {
              return new Promise<string | null>((res) => {
                pendingCaptureResolve = res;
              });
            }
            return Promise.resolve(makeTinyPngDataUrl());
          },
          captureRightCanvases: (theme) => {
            rightThemeCalls.push(theme);
            return [];
          },
          serializeSession: () => ({ version: 1 }),
        }),
        onImportSession: () => {},
      });
      win.document.body.appendChild(modal.el as unknown as Parameters<typeof win.document.body.appendChild>[0]);

      // 1. WAI-ARIA tabpanel wiring & roving tabindex
      const tabs = Array.from(modal.el.querySelectorAll<HTMLButtonElement>('[role="tab"][data-export-mode]'));
      const panels = Array.from(modal.el.querySelectorAll<HTMLElement>('[role="tabpanel"][data-export-panel]'));
      assert.equal(tabs.length, 4);
      assert.equal(panels.length, 4);
      for (const tab of tabs) {
        const mode = tab.dataset.exportMode!;
        const panel = modal.el.querySelector<HTMLElement>(`[data-export-panel="${mode}"]`)!;
        assert.ok(tab.id, `tab ${mode} must have id`);
        assert.ok(panel.id, `panel ${mode} must have id`);
        assert.equal(tab.getAttribute('aria-controls'), panel.id);
        assert.equal(panel.getAttribute('aria-labelledby'), tab.id);
      }

      modal.open('figure');
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(tabs[0].getAttribute('tabindex'), '0');
      assert.equal(tabs[1].getAttribute('tabindex'), '-1');

      tabs[2].click();
      assert.equal(tabs[2].getAttribute('aria-selected'), 'true');
      assert.equal(tabs[2].getAttribute('tabindex'), '0');
      assert.equal(tabs[0].getAttribute('aria-selected'), 'false');
      assert.equal(tabs[0].getAttribute('tabindex'), '-1');
      assert.equal(panels[2].hidden, false);
      assert.equal(panels[0].hidden, true);

      // Switch back to figure and toggle theme/resolution
      tabs[0].click();
      await new Promise((r) => setTimeout(r, 15));
      const lightBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-theme="light"]')!;
      const res3Btn = modal.el.querySelector<HTMLButtonElement>('[data-export-resolution="3"]')!;
      lightBtn.click();
      res3Btn.click();
      assert.ok(rightThemeCalls.includes('light'));
      assert.match(modal.el.querySelector('[data-slot="figure-meta"]')?.textContent || '', /450 DPI/);

      // 2. Normal toBlob PNG export injects 450 DPI pHYs chunk
      const dlBtn = modal.el.querySelector<HTMLButtonElement>('[data-export-download-png]')!;
      dlBtn.click();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(capturedObjectUrls.length, 1);
      const normalBytes = new Uint8Array(await capturedObjectUrls[0].arrayBuffer());
      assert.equal(readPhysDpi(normalBytes).xPpm, Math.round(450 / 0.0254));

      // 3. toBlob null fallback STILL injects pHYs DPI metadata via dataUrlToPngBytes
      nullBlobMode = true;
      capturedObjectUrls.length = 0;
      downloadedBlobs.length = 0;
      dlBtn.click();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(capturedObjectUrls.length, 1, 'toBlob null fallback must still use triggerBlobDownload with DPI-injected Blob');
      const fallbackBytes = new Uint8Array(await capturedObjectUrls[0].arrayBuffer());
      assert.equal(readPhysDpi(fallbackBytes).xPpm, Math.round(450 / 0.0254));
      nullBlobMode = false;

      // 4. Mid-export close() aborts downloadPublicationPng() across awaits
      modal.close();
      holdCapture = true;
      modal.open('figure');
      capturedObjectUrls.length = 0;
      dlBtn.click();
      await new Promise((r) => setTimeout(r, 10));
      modal.close();
      (pendingCaptureResolve as ((v: string | null) => void) | null)?.(makeTinyPngDataUrl());
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(capturedObjectUrls.length, 0, 'closing modal mid-PNG-export must abort download');
      assert.doesNotMatch(
        modal.el.querySelector('[data-export-status]')?.textContent || '',
        /^Saved\b/,
        'closing modal mid-PNG-export must not write Saved status',
      );
      assert.equal(dlBtn.disabled, false, 'closing modal mid-PNG-export must re-enable Download PNG button');

      // 5. open() after dispose() is a strict no-op
      const callsBeforeDispose = captureCalls;
      modal.dispose();
      modal.open('figure');
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(modal.isOpen(), false);
      assert.equal(captureCalls, callsBeforeDispose);
    } finally {
      Object.assign(g, saved);
      win.close();
    }
  });
});
