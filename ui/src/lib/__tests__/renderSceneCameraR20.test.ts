import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { Window } from 'happy-dom';

import {
  formatDeepLinkQuery,
  parseDeepLinkParams,
} from '../deepLinks';
import {
  buildLocalFallbackQuery,
  parseProjectBundleJson,
  sanitizeProjectBundle,
  serializeProjectBundle,
} from '../projectBundle';
import {
  createProjectBundleHandlers,
  handleImportSessionAction,
} from '../sessionBundleDispatcher';
import {
  buildWorkspaceHash,
  parseWorkspaceHash,
  store,
} from '../../state/store';
import {
  applyWorkspaceSession,
  captureWorkspaceSession,
  parseWorkspaceSessionJson,
  serializeWorkspaceSession,
} from '../workspaceSession';
import {
  sanitizeLoadedState,
} from '../../components/RenderStudioPanel';
import {
  Viewport3D,
  sanitizeViewportCameraState,
} from '../../components/Viewport3D';
import { settingsStore } from '../../state/settingsStore';
import {
  buildFigureVisualCaption,
  buildLatexCaption,
  buildDeepLink,
  getScaleInfo,
  projectVisibleSightlines,
  renderHighDPI,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/export3d.js';
import {
  createStudioHostBridge,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/shared/js/studioHostBridge.js';
import {
  createViewerParityMethods,
  // @ts-expect-error -- plain JS shared portal module
} from '../../../../portals/cgm/js/renderStudioCompat.js';
// @ts-expect-error -- plain JS shared portal module
import * as svoZoom from '../../../../portals/shared/js/svo_zoom_ladder.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const readRepo = (rel: string) => readFileSync(resolve(REPO_ROOT, rel), 'utf8');

function makeThreeMock() {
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
  }
  class Vector3 {
    x: number;
    y: number;
    z: number;
    matrixWorld?: { elements: number[] };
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
    add(v: Vector3) {
      this.x += v.x;
      this.y += v.y;
      this.z += v.z;
      return this;
    }
    sub(v: Vector3) {
      return new Vector3(this.x - v.x, this.y - v.y, this.z - v.z);
    }
    addScaledVector(v: Vector3, s: number) {
      this.x += v.x * s;
      this.y += v.y * s;
      this.z += v.z * s;
      return this;
    }
    multiplyScalar(s: number) {
      this.x *= s;
      this.y *= s;
      this.z *= s;
      return this;
    }
    divideScalar(s: number) {
      return this.multiplyScalar(1 / s);
    }
    dot(v: Vector3) {
      return this.x * v.x + this.y * v.y + this.z * v.z;
    }
    crossVectors(a: Vector3, b: Vector3) {
      const x = a.y * b.z - a.z * b.y;
      const y = a.z * b.x - a.x * b.z;
      const z = a.x * b.y - a.y * b.x;
      this.x = x;
      this.y = y;
      this.z = z;
      return this;
    }
    cross(v: Vector3) {
      return new Vector3().crossVectors(this, v);
    }
    length() {
      return Math.hypot(this.x, this.y, this.z);
    }
    lengthSq() {
      return this.x * this.x + this.y * this.y + this.z * this.z;
    }
    normalize() {
      const l = this.length() || 1;
      this.x /= l;
      this.y /= l;
      this.z /= l;
      return this;
    }
    setLength(l: number) {
      return this.normalize().multiplyScalar(l);
    }
    distanceTo(v: Vector3) {
      return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
    }
    lerp(v: Vector3, t: number) {
      this.x += (v.x - this.x) * t;
      this.y += (v.y - this.y) * t;
      this.z += (v.z - this.z) * t;
      return this;
    }
    lerpVectors(a: Vector3, b: Vector3, t: number) {
      this.x = a.x + (b.x - a.x) * t;
      this.y = a.y + (b.y - a.y) * t;
      this.z = a.z + (b.z - a.z) * t;
      return this;
    }
    applyAxisAngle(axis: Vector3, angle: number) {
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const t = 1 - c;
      const k = axis;
      const x = this.x, y = this.y, z = this.z;
      const dot = k.x * x + k.y * y + k.z * z;
      const cx = k.y * z - k.z * y;
      const cy = k.z * x - k.x * z;
      const cz = k.x * y - k.y * x;
      this.x = x * c + cx * s + k.x * dot * t;
      this.y = y * c + cy * s + k.y * dot * t;
      this.z = z * c + cz * s + k.z * dot * t;
      return this;
    }
    setFromMatrixColumn(mat: { elements: number[] }, col: number) {
      const o = col * 4;
      this.x = mat.elements[o];
      this.y = mat.elements[o + 1];
      this.z = mat.elements[o + 2];
      return this;
    }
    applyMatrix4(mat: { elements?: number[]; apply?: (v: Vector3) => Vector3 }) {
      if (typeof mat?.apply === 'function') {
        const res = mat.apply(this);
        this.copy(res);
      }
      return this;
    }
    toArray(): [number, number, number] {
      return [this.x, this.y, this.z];
    }
  }
  class Color {
    r = 0;
    g = 0;
    b = 0;
    constructor(hex?: number | string) {
      if (typeof hex === 'number') {
        this.r = ((hex >> 16) & 255) / 255;
        this.g = ((hex >> 8) & 255) / 255;
        this.b = (hex & 255) / 255;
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
      const out = new Color();
      out.r = this.r;
      out.g = this.g;
      out.b = this.b;
      return out;
    }
    setHex() {
      return this;
    }
  }
  class PerspectiveCamera {
    fov: number;
    aspect: number;
    near: number;
    far: number;
    zoom = 1;
    position = new Vector3(0, 0, 520);
    up = new Vector3(0, 1, 0);
    matrixWorld = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
    matrixWorldInverse = {
      apply: (v: Vector3) => v.sub(this.position),
    };
    projectionMatrix = {
      apply: (v: Vector3) => {
        const f = 1 / Math.tan((this.fov * Math.PI) / 360);
        const w = Math.max(1e-6, -v.z);
        return new Vector3((f * v.x) / (this.aspect * w), (f * v.y) / w, 0);
      },
    };
    isOrthographicCamera = false;
    projUpdated = 0;
    constructor(fov = 22, aspect = 1, near = 0.5, far = 20000) {
      this.fov = fov;
      this.aspect = aspect;
      this.near = near;
      this.far = far;
    }
    lookAt(tgt: Vector3) {
      const fwd = tgt.sub(this.position).normalize();
      let right = fwd.cross(this.up);
      if (right.lengthSq() < 1e-10) right = new Vector3(1, 0, 0);
      right.normalize();
      const up = right.cross(fwd).normalize();
      this.matrixWorld.elements = [
        right.x, right.y, right.z, 0,
        up.x, up.y, up.z, 0,
        -fwd.x, -fwd.y, -fwd.z, 0,
        this.position.x, this.position.y, this.position.z, 1,
      ];
    }
    updateMatrixWorld() {}
    updateProjectionMatrix() {
      this.projUpdated += 1;
    }
  }
  class OrthographicCamera {
    left: number;
    right: number;
    top: number;
    bottom: number;
    near: number;
    far: number;
    zoom = 1;
    position = new Vector3(0, 0, 520);
    up = new Vector3(0, 1, 0);
    matrixWorld = { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] };
    matrixWorldInverse = {
      apply: (v: Vector3) => v.sub(this.position),
    };
    projectionMatrix = {
      apply: (v: Vector3) => {
        const hw = Math.max(1e-6, (this.right - this.left) / (2 * this.zoom));
        const hh = Math.max(1e-6, (this.top - this.bottom) / (2 * this.zoom));
        return new Vector3(v.x / hw, v.y / hh, 0);
      },
    };
    isOrthographicCamera = true;
    projUpdated = 0;
    constructor(left = -100, right = 100, top = 100, bottom = -100, near = -20000, far = 20000) {
      this.left = left;
      this.right = right;
      this.top = top;
      this.bottom = bottom;
      this.near = near;
      this.far = far;
    }
    lookAt() {}
    updateMatrixWorld() {}
    updateProjectionMatrix() {
      this.projUpdated += 1;
    }
  }
  class WebGLRenderTarget {
    texture = {};
    dispose() {}
  }
  class Scene {
    children: unknown[] = [];
    add(o: unknown) {
      this.children.push(o);
    }
  }
  class PlaneGeometry {
    dispose() {}
  }
  class ShaderMaterial {
    dispose() {}
  }
  class Mesh {
    geometry: PlaneGeometry;
    constructor(geometry: PlaneGeometry) {
      this.geometry = geometry;
    }
  }
  return {
    Vector2,
    Vector3,
    Color,
    PerspectiveCamera,
    OrthographicCamera,
    WebGLRenderTarget,
    Scene,
    PlaneGeometry,
    ShaderMaterial,
    Mesh,
    HalfFloatType: 1,
    UnsignedByteType: 2,
    RGBAFormat: 3,
    NearestFilter: 4,
    GLSL3: '300 es',
  };
}

function makeOrbitControlsStub(camera: { position: InstanceType<ReturnType<typeof makeThreeMock>['Vector3']> }, target: InstanceType<ReturnType<typeof makeThreeMock>['Vector3']>) {
  const ctl = {
    object: camera,
    target,
    minDistance: 0.4,
    maxDistance: 5600,
    minZoom: 0.05,
    maxZoom: 200,
    updateCalls: 0,
    update() {
      this.updateCalls += 1;
      const cam = this.object as { position: typeof target; isOrthographicCamera?: boolean; zoom?: number };
      if (!cam.isOrthographicCamera) {
        const off = cam.position.sub(this.target);
        const d = off.length();
        const clamped = Math.max(this.minDistance, Math.min(this.maxDistance, d));
        if (d > 1e-12 && Math.abs(clamped - d) > 1e-9) {
          off.normalize().multiplyScalar(clamped);
          cam.position.copy(this.target).add(off);
        }
      } else if (typeof cam.zoom === 'number') {
        cam.zoom = Math.max(this.minZoom, Math.min(this.maxZoom, cam.zoom));
      }
    },
  };
  return ctl;
}

describe('R20 #1868 render.scene.camera behavioral verification', () => {
  it('Finding 1: unified3d applyCameraStep, applyCameraPreset, and runSvoZoom3D honor deep-zoom bounds and scale perspCam.near', async () => {
    const unifiedSrc = readRepo('portals/unified3d/index.html');
    const startIdx = unifiedSrc.indexOf('function normalizeCameraPreset(raw)');
    const endIdx = unifiedSrc.indexOf('window.__cgsCameraStep = applyCameraStep;');
    assert.ok(startIdx > 0 && endIdx > startIdx, 'Must locate unified3d camera functions');
    const svoStart = unifiedSrc.indexOf('async function runSvoZoom3D(msg)');
    const svoEnd = unifiedSrc.indexOf('const adaptiveQualityState = {');
    assert.ok(svoStart > 0 && svoEnd > svoStart, 'Must locate runSvoZoom3D');

    const T = makeThreeMock();
    const cam = new T.PerspectiveCamera(22, 1, 0.5, 20000);
    cam.position.set(0, 0, 520);
    const ctl = makeOrbitControlsStub(cam, new T.Vector3(0, 0, 0));
    ctl.minDistance = 0.4;
    ctl.maxDistance = 5600;
    const posted: unknown[] = [];
    let fovValue = 22;
    let activeCam: unknown = cam;

    const viewer = {
      THREE: T,
      get camera() {
        return activeCam;
      },
      controls: ctl,
      frame: { Lhat: [0, 0, 1], xhat: [1, 0, 0], yhat: [0, 1, 0] },
      halfExtent: 400,
      get fov() {
        return fovValue;
      },
      setFov(v: number) {
        fovValue = v;
        cam.fov = v;
        cam.updateProjectionMatrix();
      },
      render() {},
    };

    const sandbox: Record<string, unknown> = {
      Math,
      Number,
      Array,
      Boolean,
      String,
      Object,
      Promise,
      performance: { now: () => 0 },
      requestAnimationFrame: (fn: (t: number) => void) => {
        fn(1000);
        return 1;
      },
      cancelAnimationFrame: () => {},
      window: {
        addEventListener: () => {},
        matchMedia: () => ({ matches: true }),
      },
      clampNum: (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v)),
      view3dRulesNow: null,
      showToast: () => {},
      viewer,
      app: { halfKpc: 400, config: { frame: viewer.frame } },
      qs: new URLSearchParams('scale=CGM'),
      isLocalViz: true,
      cancelled: false,
      homeCameraPose: null,
      camAnimToken: 0,
      camAnimRaf: 0,
      pendingCameraPreset: null,
      currentCameraPreset: null,
      postToParent: (m: unknown) => posted.push(m),
      sfx: () => {},
      onSuperresCameraInteractStart: () => {},
      onCompareInteractStart: () => {},
      isReducedMotion: () => true,
      parcelState: { active: false, emphasis: 0 },
      partTypeState: { dm: false, smbh: false },
      updateParcelOverlayDOM: () => {},
      renderPartTypeOverlay2D: () => {},
      currentRenderMode: 'clipmap',
      scheduleSuperresRender: () => {},
      SUPERRES_SETTLE_MS: 80,
      cmp3dMode: 'off',
      scheduleCompareCapture: () => {},
      CMP_SETTLE_MS: 80,
      stageEl: { clientWidth: 800, clientHeight: 800 },
      svoZoomSeq: 0,
      svoZoomAbort: null,
      adaptiveLodState: { field: 'nH', refinementMode: 'simulation_driven', maxDepth: 4, brickSize: 16, vramBudgetMb: 256, bricks: [] },
      applyAdaptiveLod3D: async () => {},
      nextFrame: async () => {},
      AbortController,
      fetch: async () => ({
        ok: true,
        json: async () => ({
          domain_center_kpc: [0, 0, 0],
          domain_half_size_kpc: 400,
          target_kpc: [0, 0, 0],
          target_source: 'origin',
          steps: [
            { zoom_scale_kpc: 100, selected: [] },
            { zoom_scale_kpc: 0.25, selected: [] },
          ],
        }),
      }),
      svoZoom,
    };
    const scriptBody = `
      ${unifiedSrc.slice(startIdx, endIdx)}
      ${unifiedSrc.slice(svoStart, svoEnd)}
      this.__exports = {
        captureHomeCameraPose,
        applyCameraPreset,
        applyCameraStep,
        runSvoZoom3D,
      };
    `;
    vm.runInNewContext(scriptBody, sandbox);
    const exportsObj = sandbox.__exports as {
      captureHomeCameraPose: (v: unknown) => void;
      applyCameraPreset: (p: string, opts?: { silent?: boolean }) => boolean;
      applyCameraStep: (step: Record<string, unknown>) => boolean;
      runSvoZoom3D: (msg: Record<string, unknown>) => Promise<void>;
    };

    exportsObj.captureHomeCameraPose(viewer);

    // 1. Wheel/SVO zoomed-in camera at d = 10 kpc (well inside baseDist * 0.14 = 72.8 kpc)
    cam.position.set(0, 0, 10);
    assert.equal(exportsObj.applyCameraStep({ kind: 'zoom', factor: 0.85 }), true);
    const afterStepDist = cam.position.distanceTo(ctl.target);
    assert.ok(
      Math.abs(afterStepDist - 8.5) < 1e-6,
      `applyCameraStep zoom from 10 kpc must reach 8.5 kpc without snapping to 72.8, got ${afterStepDist}`,
    );
    assert.ok(cam.near < 0.05, `perspCam.near must scale down at deep zoom, got ${cam.near}`);

    // Pressing face-on preset at d = 8.5 kpc must keep d = 8.5 kpc (not snap outward to 72.8)
    assert.equal(exportsObj.applyCameraPreset('face-on', { silent: true }), true);
    assert.ok(
      Math.abs(cam.position.distanceTo(ctl.target) - 8.5) < 1e-4,
      `applyCameraPreset('face-on') must preserve deep-zoom distance 8.5 kpc, got ${cam.position.distanceTo(ctl.target)}`,
    );

    // Zooming all the way to minDistance clamps cleanly at 0.4 kpc
    cam.position.set(0, 0, 0.5);
    assert.equal(exportsObj.applyCameraStep({ kind: 'zoom', factor: 0.5 }), true);
    assert.ok(Math.abs(cam.position.distanceTo(ctl.target) - 0.4) < 1e-6);
    assert.ok(cam.near <= 0.001, `perspCam.near must shrink at d = 0.4 kpc, got ${cam.near}`);

    // 2. runSvoZoom3D targeting 0.25 kpc even when ctl.minDistance starts at 15 kpc
    ctl.minDistance = 15;
    cam.position.set(0, 0, 520);
    await exportsObj.runSvoZoom3D({});
    const expectedFinestDist = svoZoom.cameraDistanceForScale(0.25, 22);
    assert.ok(
      Math.abs(cam.position.distanceTo(ctl.target) - expectedFinestDist) < 1e-4,
      `runSvoZoom3D must reach finest SVO step (${expectedFinestDist}) without ctl.update() clamping to 15`,
    );
    assert.ok(ctl.minDistance <= expectedFinestDist, 'ctl.minDistance must adapt for SVO deep zoom');
    assert.ok(cam.near < 0.01, 'perspCam.near must adapt for SVO deep zoom');

    // 3. Reset in orthographic mode restores zoom, ortho frustum bounds, FOV, and minDistance
    const orthoCam = new T.OrthographicCamera(-5, 5, 5, -5, -20000, 20000);
    orthoCam.zoom = 4.5;
    activeCam = orthoCam;
    ctl.object = orthoCam as unknown as typeof cam;
    viewer.setFov(55);
    assert.equal(exportsObj.applyCameraPreset('reset', { silent: true }), true);
    assert.equal(orthoCam.zoom, 1, 'reset must restore orthoCam.zoom = 1');
    const expectedHomeHv = 520 * Math.tan((22 * Math.PI) / 360);
    assert.ok(
      Math.abs(orthoCam.top - expectedHomeHv) < 1e-4,
      `reset must restore orthoCam.top to ${expectedHomeHv}, got ${orthoCam.top}`,
    );
    assert.equal(fovValue, 22, 'reset must restore perspCam FOV to home FOV');
    assert.equal(ctl.minDistance, 0.4, 'reset must restore home controls.minDistance');
  });

  it('Finding 1: local3d/index.html & cgm/js/viewer3d.js honor ICM/IGM scale bounds', () => {
    const localSrc = readRepo('portals/local3d/index.html');
    assert.ok(localSrc.includes('scale === "ICM" ? "/portals/icm/js/viewer3d.js"'), 'local3d must route hosted ICM/IGM/ISM to scale viewer');
    assert.ok(localSrc.includes('scale === "ICM" ? 4000 : scale === "IGM" ? 25000'), 'local3d must derive scale-appropriate halfKpc');
    const cgmSrc = readRepo('portals/cgm/js/viewer3d.js');
    const pStart = cgmSrc.indexOf('export const PIVOT =');
    const pEnd = cgmSrc.indexOf('export function rayPivot(');
    const helperCode = cgmSrc.slice(pStart, pEnd).replace(/\bexport\s+/g, '');
    const sb: Record<string, unknown> = { Math, Number, String, Object };
    vm.runInNewContext(`${helperCode}\nthis.__out = { parseCam, parsePivot };`, sb);
    const { parseCam: parseCamFn, parsePivot: parsePivotFn } = sb.__out as {
      parseCam: (s: string, maxCoord?: number) => { p: number[]; u: number[] } | null;
      parsePivot: (s: string, maxPivot?: number) => number[] | null;
    };
    const igmCam = parseCamFn('18000,0,0,0,1,0', 56000);
    assert.deepEqual(Array.from(igmCam?.p ?? []), [18000, 0, 0]);
    const igmPivot = parsePivotFn('12000,-3000,500', 25000);
    assert.deepEqual(Array.from(igmPivot ?? []), [12000, -3000, 500]);
  });

  it('Finding 2: export3d orthographic renderHighDPI, getScaleInfo, captions, sightline clipping & deep links', async () => {
    const T = makeThreeMock();
    const orthoCam = new T.OrthographicCamera(-100, 100, 100, -100, -20000, 20000);
    orthoCam.position.set(0, 0, 520);
    orthoCam.zoom = 2;
    const tgt = new T.Vector3(0, 0, 0);

    const orthoViewer = {
      THREE: T,
      camera: orthoCam,
      controls: { target: tgt },
      species: 'nH',
      mode: 'integral',
      app: {
        config: {
          galaxy: { sim: 'TNG50-1', subhalo_id: '488530', redshift: 0, R200c_kpc: 200 },
        },
        entries: () => [],
      },
      getSceneSnapshot: () => ({
        species: 'nH',
        mode: 'integral',
        transfer: { lo: 13.5, hi: 21.5, cmap: 'tng_dusk' },
        camera: {
          position: [0, 0, 520],
          target: [0, 0, 0],
          up: [0, 1, 0],
          fov: 35,
          projection: 'ortho',
          orthoZoom: 2,
          orthoTop: 100,
        },
        pivot: [0, 0, 0],
      }),
    };

    const scaleInfo = getScaleInfo(orthoViewer, 800, 800);
    assert.equal(scaleInfo.fovH, 100, 'ortho getScaleInfo fovH must equal (top - bottom) / zoom');
    assert.ok(Number.isFinite(scaleInfo.barKpc) && scaleInfo.barKpc > 0);
    assert.ok(buildLatexCaption(orthoViewer).includes('100\\,\\mathrm{kpc}'));
    assert.ok(buildFigureVisualCaption(orthoViewer).includes('100 kpc'));

    const withRay = (selectedSightline: string) => ({
      ...orthoViewer,
      getSceneSnapshot: () => ({ ...orthoViewer.getSceneSnapshot(), selectedSightline }),
    });
    for (const caption of [buildLatexCaption, buildFigureVisualCaption]) {
      assert.ok(!caption(withRay('custom-ray')).includes('custom-ray'), "the viewer's own id is no name");
      assert.ok(caption(withRay('s0042')).includes('s0042'));
    }

    const link = buildDeepLink(orthoViewer);
    assert.ok(link.includes('proj=ortho') && link.includes('oz=2') && link.includes('ot=100') && link.includes('fov=35'));

    // renderHighDPI in orthographic mode: U.uPxAng.value must be finite and equal fovH / H
    const capturedUniforms: number[] = [];
    const oldDoc = (globalThis as { document?: unknown }).document;
    const win = new Window();
    (globalThis as { document?: unknown }).document = win.document;
    try {
      const fakeCtx = {
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData: () => {},
        fillRect: () => {},
        drawImage: () => {},
      };
      const fakeCanvas = {
        width: 400,
        height: 400,
        clientWidth: 400,
        clientHeight: 400,
        getContext: () => fakeCtx,
      };
      const origCreateElement = win.document.createElement.bind(win.document);
      (win.document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) => {
        if (tag === 'canvas') return { ...fakeCanvas };
        return origCreateElement(tag);
      };
      const U = {
        uBg: { value: new T.Color() },
        uExact: { value: 0 },
        uSpv: { value: 1 },
        uPxAng: { value: 0 },
        uSub: { value: new T.Vector2(0, 0) },
        uAccW: { value: 1 },
        uFrame: { value: 0 },
      };
      const hiViewer = {
        ...orthoViewer,
        el: { clientWidth: 400, clientHeight: 400 },
        canvas: fakeCanvas,
        volScene: new T.Scene(),
        uniforms: U,
        renderer: {
          extensions: { has: () => true },
          getRenderTarget: () => null,
          setRenderTarget: () => {},
          setClearColor: () => {},
          clear: () => {},
          autoClear: true,
          render: () => {
            capturedUniforms.push(U.uPxAng.value);
          },
          readRenderTargetPixels: () => {},
        },
      };
      await renderHighDPI(hiViewer, { scale: 2, background: 'black', sceneLines: false });
      assert.ok(capturedUniforms.length > 0);
      assert.ok(Number.isFinite(capturedUniforms[0]), 'renderHighDPI uPxAng must be finite in ortho mode');
      assert.ok(Math.abs(capturedUniforms[0] - 100 / 800) < 1e-9);
      assert.equal(orthoCam.left, -100);
      assert.equal(orthoCam.right, 100);
    } finally {
      (globalThis as { document?: unknown }).document = oldDoc;
      win.close();
    }

    // projectVisibleSightlines clips partially behind-near segments instead of dropping them
    const perspCam = new T.PerspectiveCamera(45, 1, 0.5, 5000);
    perspCam.position.set(0, 0, 50);
    perspCam.lookAt(new T.Vector3(0, 0, 0));
    const clipped = projectVisibleSightlines(
      {
        THREE: T,
        camera: perspCam,
        app: {
          getState: () => ({ id: 'ray-1' }),
          entries: () => [
            {
              id: 'ray-1',
              p0: [0, 0, 100], // behind camera (v.z = +50 > -0.5)
              p1: [10, 0, -100], // in front of near plane (v.z = -150)
            },
          ],
        },
        getSceneSnapshot: () => ({ linesMode: 'selected', selectedSightline: 'ray-1' }),
      },
      800,
      800,
    );
    assert.equal(clipped.length, 1, 'partially behind-camera sightline must be clipped, not dropped');
    assert.ok(Number.isFinite(clipped[0].x1) && Number.isFinite(clipped[0].x2));
  });

  it('Finding 2 & 3: all 4 viewer3d portals clamp polar angle, slerp 180-deg goTo(), reset ortho, and round-trip snapshots/URLs', () => {
    const T = makeThreeMock();
    for (const portal of ['cgm', 'icm', 'igm', 'ism']) {
      const rel = `portals/${portal}/js/viewer3d.js`;
      const src = readRepo(rel);
      assert.match(src, /controls\.minPolarAngle\s*=\s*0\.02;\s*controls\.maxPolarAngle\s*=\s*Math\.PI\s*-\s*0\.02;/, `${rel}: missing OrbitControls polar bounds`);
      assert.match(src, /orthoCam\.zoom\s*=\s*1;\s*orthoCam\.updateProjectionMatrix\(\);/, `${rel}: missing orthoCam.zoom reset`);

      // Extract and run slerpDir + goTo on a 180-deg flip
      const slerpIdx = src.indexOf('function slerpDir(');
      const setPresetIdx = src.indexOf('function setPreset(');
      assert.ok(slerpIdx > 0 && setPresetIdx > slerpIdx, `${rel}: missing slerpDir/goTo`);
      const goToSnippet = src.slice(slerpIdx, setPresetIdx);
      const cam = new T.PerspectiveCamera(22, 1, 0.5, 20000);
      cam.position.set(0, 0, 520);
      cam.up.set(0, 1, 0);
      const ctl = makeOrbitControlsStub(cam, new T.Vector3(0, 0, 0));
      let rafCb: ((t: number) => void) | null = null;
      const gSandbox: Record<string, unknown> = {
        T,
        Math,
        anim: 0,
        camera: cam,
        controls: ctl,
        Lv: new T.Vector3(0, 0, 1),
        Yv: new T.Vector3(0, 1, 0),
        reduced: () => false,
        performance: { now: () => 0 },
        requestAnimationFrame: (cb: (t: number) => void) => {
          rafCb = cb;
          return 1;
        },
        syncPerspectiveNearPlane: () => {},
        clearTimeout: () => {},
        quietT: 0,
        moving: false,
        render: () => {},
        selId: null,
        select: () => {},
        manifest: null,
        species: null,
        ensure: async () => {},
        syncPivot: () => {},
      };
      vm.runInNewContext(`${goToSnippet}\nthis.__goTo = goTo;`, gSandbox);
      const goToFn = gSandbox.__goTo as (pos: unknown, target: unknown, up: unknown) => void;
      goToFn(new T.Vector3(0, 0, -520), new T.Vector3(0, 0, 0), new T.Vector3(0, 1, 0));
      // Evaluate midpoint (t = 275ms of 550ms => f = 0.5 => e = 0.5)
      assert.ok(rafCb);
      (rafCb as (t: number) => void)(275);
      const midDist = cam.position.distanceTo(ctl.target);
      assert.ok(
        Math.abs(midDist - 520) < 1e-4,
        `${rel}: 180-deg goTo() midpoint must keep radius 520 instead of crossing target, got ${midDist}`,
      );

      // Verify getSceneSnapshot & applySceneSnapshot restore projection, fov, depthBounds, orthoZoom, orthoTop
      const snapStart = src.indexOf('function getSceneSnapshot()');
      const snapEnd = src.indexOf('function writeCamUrl()');
      assert.ok(snapStart > 0 && snapEnd > snapStart, `${rel}: missing snapshot functions`);
      const snapSrc = src.slice(snapStart, snapEnd);
      assert.ok(snapSrc.includes('orthoZoom:'), `${rel}: getSceneSnapshot must include orthoZoom`);
      assert.ok(snapSrc.includes('setProjectionMode(snap.camera.projection)'), `${rel}: applySceneSnapshot must restore projection`);
      assert.ok(snapSrc.includes('setFov(+snap.camera.fov)'), `${rel}: applySceneSnapshot must restore fov`);
      assert.ok(snapSrc.includes('setDepthBounds(+snap.depthBounds[0], +snap.depthBounds[1])'), `${rel}: applySceneSnapshot must restore depthBounds`);
    }

    // Verify renderStudioCompat getCameraPose includes orthoZoom & orthoTop in ortho mode
    let projMode = 'persp';
    const persp = new T.PerspectiveCamera(22, 1, 0.5, 20000);
    const ortho = new T.OrthographicCamera(-60, 60, 60, -60, -20000, 20000);
    ortho.zoom = 2.5;
    ortho.position.set(10, 20, 30);
    const parity = createViewerParityMethods({
      camera: persp,
      controls: { target: new T.Vector3(0, 0, 0) },
      perspCam: persp,
      orthoCam: ortho,
      getCamera: () => (projMode === 'ortho' ? ortho : persp),
      getCurFov: () => 34,
      getProjMode: () => projMode,
      TEX: new Map(),
      PEND: new Map(),
      FADE: new Map(),
      SLOT: {},
      haveOf: () => ({}),
      lodWindow: () => [],
      half: () => 100,
      mask0: () => 400,
      calcWinIdx: () => 0,
      keyOf: () => '',
      half2: () => new Uint8Array(),
      toDisk: (v: { toArray: () => number[] }) => v.toArray(),
      lab: () => '',
      fld: () => null,
      isVel: () => false,
      weighted: () => false,
      velView: () => null,
      canShow: () => false,
      modeOk: () => false,
      wKey: () => null,
      emisKey: () => null,
      fieldTf: () => ({ lo: 0, hi: 1, cmap: 'inferno', opacity: 1 }),
      specOf: () => null,
      getWinDefault: () => [0, 1],
      fadeDex: () => {},
      VOL: { k: 1, gain: 1 },
      lut: () => new Uint8Array(1024),
      viewPlan: () => ({ order: [] }),
      STAR_L: [],
      GAS_L: [],
      VEL_COMP_KEYS: [],
    });
    assert.equal(parity.getCameraPose().orthoZoom, undefined);
    projMode = 'ortho';
    const oPose = parity.getCameraPose();
    assert.equal(oPose.projection, 'ortho');
    assert.equal(oPose.orthoZoom, 2.5);
    assert.equal(oPose.orthoTop, 60);
    assert.deepEqual(oPose.position, [10, 20, 30]);
  });

  it('Finding 2: deepLinks, store, projectBundle, workspaceSession, and sessionBundleDispatcher round-trip camera state', async () => {
    const query = formatDeepLinkQuery({
      mode: 'research',
      theme: 'dark',
      cam: '10,20,30,0,1,0',
      pv: '1,2,3',
      proj: 'ortho',
      fov: 42,
      oz: 2.25,
      ot: 85,
    });
    const parsedLink = parseDeepLinkParams(query);
    assert.equal(parsedLink.cam, '10,20,30,0,1,0');
    assert.equal(parsedLink.pv, '1,2,3');
    assert.equal(parsedLink.proj, 'ortho');
    assert.equal(parsedLink.fov, 42);
    assert.equal(parsedLink.oz, 2.25);
    assert.equal(parsedLink.ot, 85);

    const hash = buildWorkspaceHash({
      scale: 'CGM',
      objectId: 'tng50_472',
      layoutMode: 'split',
      theme: 'dark',
      cam: '10,20,30,0,1,0',
      proj: 'ortho',
      fov: 42,
      oz: 2.25,
      ot: 85,
    });
    const parsedHash = parseWorkspaceHash(hash) as Record<string, unknown>;
    assert.equal(parsedHash.cam, '10,20,30,0,1,0');
    assert.equal(parsedHash.proj, 'ortho');
    assert.equal(parsedHash.fov, 42);

    store.setShareableCameraProvider(() => ({
      position: [12, 34, 56],
      target: [0, 0, 0],
      up: [0, 1, 0],
      fov: 38,
      projection: 'ortho',
      orthoZoom: 1.75,
      orthoTop: 90,
    }));
    const shareUrl = store.getShareableUrl();
    store.setShareableCameraProvider(null);
    assert.ok(shareUrl.includes('cam=12%2C34%2C56%2C0%2C1%2C0') && shareUrl.includes('proj=ortho') && shareUrl.includes('oz=1.75'));

    // .halosight.json round-trip
    const ws = captureWorkspaceSession({
      appVersion: '0.8.2',
      capturedUtc: '2026-12-06T00:00:00Z',
      activeObject: { id: 'native-tng50-472', scale: 'CGM', name: 'Subhalo 472', suite: 'TNG50-1', redshift: 0 },
      workspaceTab: 'cgm',
      layoutMode: 'split',
      theme: 'dark',
      iconStyle: 'monochrome-integrated',
      brandLogo: 'solar_sapphire',
      sightlineEnabled: true,
      ray: { impactB: 0.25, azimuthDeg: 35, inclinationDeg: 60 },
      colormap: 'inferno',
      camera: {
        position: [15, 25, 35],
        target: [1, 2, 3],
        up: [0, 1, 0],
        fov: 44,
        projection: 'ortho',
        orthoZoom: 2.1,
        orthoTop: 80,
        autoOrbit: true,
      },
      backendModeByToolkit: {},
    });
    const parsedWs = parseWorkspaceSessionJson(serializeWorkspaceSession(ws));
    assert.equal(parsedWs.ok, true);
    if (parsedWs.ok) {
      let appliedCam: unknown = null;
      applyWorkspaceSession(parsedWs.session, {
        resolveObject: () => null,
        selectObject: () => {},
        setScale: () => {},
        setWorkspaceTab: () => {},
        setLayoutMode: () => {},
        setTheme: () => {},
        setIconAndLogoStyle: () => {},
        setSightline: () => {},
        setColormap: () => {},
        setCamera: (c) => {
          appliedCam = c;
        },
        setBackendModeOverrides: () => {},
      });
      assert.deepEqual(appliedCam, parsedWs.session.camera);
    }

    // .cgsproj.json & cgs-session dispatcher round-trip
    const appliedPoses: unknown[] = [];
    const livePose = {
      position: [100, 0, 0] as [number, number, number],
      target: [0, 0, 0] as [number, number, number],
      up: [0, 0, 1] as [number, number, number],
      fov: 36,
      projection: 'ortho' as const,
      orthoZoom: 1.5,
      orthoTop: 95,
    };
    const handlers = createProjectBundleHandlers({
      spectra: { getActiveSpectra: () => [] } as never,
      viewport: {
        getCameraPose: () => livePose,
        applyCameraPose: (p) => appliedPoses.push(p),
      },
      isAdaptiveLodOpen: () => false,
      setUiMode: () => {},
      applyLayerFromParam: () => {},
      applyPaletteFromParam: () => {},
      openLabByDeepLinkId: () => true,
      activateWorkspace: () => {},
    });
    const bundle = handlers.captureCurrentBundle();
    assert.equal(bundle.viewport.camera?.fov, 36);
    assert.equal(bundle.viewport.camera?.projection, 'ortho');
    const reparsed = parseProjectBundleJson(serializeProjectBundle(bundle));
    assert.equal(reparsed.ok, true);
    if (reparsed.ok) {
      assert.ok(buildLocalFallbackQuery(reparsed.bundle).includes('proj=ortho'));
      await handlers.applyProjectBundle(reparsed.bundle);
      assert.equal(appliedPoses.length, 1);
    }

    const sanitized = sanitizeProjectBundle({ viewport: { azimuth_deg: 90, elevation_deg: 45, zoom_kpc: 50 } });
    await handlers.applyProjectBundle(sanitized.bundle);
    assert.deepEqual(appliedPoses[1], { azimuthDeg: 90, elevationDeg: 45, zoomKpc: 50 });

    await handleImportSessionAction(
      {
        spectra: {} as never,
        split: { setRatio: () => {} } as never,
        viewport: { applyCameraPose: (p) => appliedPoses.push(p) },
        setActiveRightTab: () => {},
        applyAnalysisSessionState: () => {},
        showToast: () => {},
      },
      { autoOrbit: true, camera: livePose },
    );
    assert.equal((appliedPoses[2] as { fov?: number }).fov, 36);
    assert.equal((appliedPoses[2] as { autoOrbit?: boolean }).autoOrbit, true);
  });

  it('Finding 4: unified3d drawer tablist Arrow keys switch tabs without stepping camera; studioHostBridge handles cgs:camera-step; Viewport3D syncs pendingStudioCamera; RenderStudioPanel clamps FOV to [15, 90]', () => {
    // 1. unified3d tablist ArrowLeft/ArrowRight
    const unifiedSrc = readRepo('portals/unified3d/index.html');
    const tabStart = unifiedSrc.indexOf('drawerTabsEl?.addEventListener("keydown"');
    const tabEnd = unifiedSrc.indexOf('pillControlsBtn?.addEventListener(', tabStart);
    const keyStart = unifiedSrc.indexOf('window.addEventListener("keydown", (e) => {\n  if (e.isComposing)', tabEnd);
    const keyEnd = unifiedSrc.indexOf('let headObserver = null;', keyStart);
    assert.ok(tabStart > 0 && tabEnd > tabStart && keyStart > tabEnd && keyEnd > keyStart);

    const win = new Window();
    win.document.body.innerHTML = `
      <div id="v3d-drawer-tabs" role="tablist">
        <button role="tab" data-drawer-tab-btn="render" aria-selected="true">Render</button>
        <button role="tab" data-drawer-tab-btn="layers" aria-selected="false">Layers</button>
        <button role="tab" data-drawer-tab-btn="camera" aria-selected="false">Camera</button>
      </div>
      <canvas id="stage-canvas" tabindex="0"></canvas>
    `;
    const drawerTabsEl = win.document.getElementById('v3d-drawer-tabs');
    const drawerTabBtns = Array.from(win.document.querySelectorAll('[data-drawer-tab-btn]'));
    const steps: unknown[] = [];
    let activeDrawerTab = 'render';
    const tabSandbox: Record<string, unknown> = {
      window: win,
      document: win.document,
      drawerTabsEl,
      drawerTabBtns,
      DRAWER_TABS: ['render', 'layers', 'camera'],
      activeDrawerTab,
      setDrawerTab: (next: string) => {
        activeDrawerTab = next;
        tabSandbox.activeDrawerTab = next;
      },
      sfx: () => {},
      cancelled: false,
      roiDragState: null,
      roiMode: false,
      drawerOpen: true,
      cmp3dMode: 'off',
      cmpSwipeHandle: null,
      forwardKeyToParent: () => {},
      triggerHandsFree: () => {},
      setRoiMode: () => {},
      setDrawerOpen: () => {},
      cancelActiveRoiDrag: () => {},
      render3dCompareOverlay: () => {},
      applyCameraStep: (s: unknown) => {
        steps.push(s);
        return true;
      },
    };
    const tabCode = `
      ${unifiedSrc.slice(tabStart, tabEnd)}
      ${unifiedSrc.slice(keyStart, keyEnd)}
    `;
    vm.runInNewContext(tabCode, tabSandbox);
    const renderTab = drawerTabBtns[0] as unknown as HTMLElement;
    renderTab.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event);
    assert.equal(tabSandbox.activeDrawerTab, 'layers', 'ArrowRight on drawer tab must switch activeDrawerTab to layers');
    assert.equal(steps.length, 0, 'ArrowRight on drawer tab must NOT step the 3D camera');

    const canvasEl = win.document.getElementById('stage-canvas')!;
    canvasEl.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as never);
    assert.equal(steps.length, 1, 'ArrowRight on stage canvas must step the 3D camera');
    win.close();

    // 2. studioHostBridge cgs:camera-step & ortho preset zoom
    const T = makeThreeMock();
    const cam = new T.PerspectiveCamera(22, 1, 0.5, 20000);
    cam.position.set(0, 0, 520);
    const ctl = makeOrbitControlsStub(cam, new T.Vector3(0, 0, 0));
    const orthoCam = new T.OrthographicCamera(-100, 100, 100, -100, -20000, 20000);
    orthoCam.position.set(0, 0, 520);
    const sent: unknown[] = [];
    let useOrtho = false;
    const mockViewer = {
      THREE: T,
      get camera() {
        return useOrtho ? orthoCam : cam;
      },
      controls: ctl,
      frame: { Lhat: [0, 0, 1], xhat: [1, 0, 0], yhat: [0, 1, 0] },
      manifest: { levels: { L0: { half_kpc: 400 }, L2: { half_kpc: 25 } }, galaxy: { R200c_kpc: 200 } },
      render() {},
      getCameraPose: () => ({
        position: (useOrtho ? orthoCam : cam).position.toArray(),
        target: ctl.target.toArray(),
        up: (useOrtho ? orthoCam : cam).up.toArray(),
        fov: 22,
        projection: useOrtho ? 'ortho' : 'persp',
      }),
    };
    const bridge = createStudioHostBridge({
      getViewer: () => mockViewer,
      postToParent: (m: unknown) => sent.push(m),
    });
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'orbit', dAzimuthDeg: 15, dElevationDeg: 0 }), true);
    assert.ok(Math.abs(cam.position.x) > 10, 'studioHostBridge cgs:camera-step orbit must rotate camera');
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'zoom', factor: 0.5 }), true);
    assert.ok(Math.abs(cam.position.distanceTo(ctl.target) - 260) < 1e-4, 'studioHostBridge cgs:camera-step zoom must scale persp distance');
    useOrtho = true;
    ctl.object = orthoCam as unknown as typeof cam;
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-step', kind: 'zoom', factor: 0.5 }), true);
    assert.equal(orthoCam.zoom, 2, 'studioHostBridge cgs:camera-step zoom must update orthoCam.zoom');
    assert.equal(bridge.handleStudioMessage({ type: 'cgs:camera-preset', preset: 'zoom-core' }), true);
    assert.ok(orthoCam.zoom > 2, 'studioHostBridge zoom-core preset must update orthoCam.zoom in ortho mode');

    // 3. Viewport3D pendingStudioCamera sync across setProjection/setFov/defaultCameraProjection
    const fakeWin = new Window();
    const oldWin = (globalThis as { window?: unknown }).window;
    const oldDoc = (globalThis as { document?: unknown }).document;
    const oldResizeObs = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
    const oldRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
    (globalThis as { window?: unknown }).window = fakeWin;
    (globalThis as { document?: unknown }).document = fakeWin.document;
    (globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe() {}
      disconnect() {}
    };
    (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = () => 1;
    try {
      const vp = new Viewport3D();
      const postedMsgs: Array<Record<string, unknown>> = [];
      (vp as unknown as { iframeReady: boolean }).iframeReady = true;
      (vp as unknown as { postRaw: (m: Record<string, unknown>) => void }).postRaw = (m) => postedMsgs.push(m);
      vp.applyStudioCamera({
        autoOrbit: false,
        orbitSpeed: 20,
        orbitReverse: false,
        fov: 32,
        projection: 'persp',
        bookmark: null,
        turntableSweep: false,
      });
      vp.setProjection('ortho');
      vp.setFov(58);
      postedMsgs.length = 0;
      (vp as unknown as { syncLiveStateAfterReady: () => void }).syncLiveStateAfterReady();
      const camSyncMsg = postedMsgs.find((m) => m.type === 'cgs:camera');
      assert.equal(camSyncMsg?.projection, 'ortho', 'pendingStudioCamera must retain setProjection("ortho") across reload');
      assert.equal(camSyncMsg?.fov, 58, 'pendingStudioCamera must retain setFov(58) across reload');

      settingsStore.update({ defaultCameraProjection: 'perspective' });
      vp.setProjection('persp');
      settingsStore.update({ defaultCameraProjection: 'orthographic' });
      postedMsgs.length = 0;
      (vp as unknown as { syncLiveStateAfterReady: () => void }).syncLiveStateAfterReady();
      const camAfterSetting = postedMsgs.find((m) => m.type === 'cgs:camera');
      assert.equal(camAfterSetting?.projection, 'ortho', 'pendingStudioCamera must honor defaultCameraProjection change');
      vp.dispose();
      settingsStore.update({ defaultCameraProjection: 'perspective' });
    } finally {
      (globalThis as { window?: unknown }).window = oldWin;
      (globalThis as { document?: unknown }).document = oldDoc;
      (globalThis as { ResizeObserver?: unknown }).ResizeObserver = oldResizeObs;
      (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = oldRaf;
      fakeWin.close();
    }

    assert.equal(sanitizeViewportCameraState({ position: [1, 2, 3], target: [0, 0, 0], up: [0, 1, 0], fov: 45, projection: 'ortho', orthoZoom: 2 })?.orthoZoom, 2);

    // 4. RenderStudioPanel sanitizeLoadedState preserves fov 15..19
    assert.equal(sanitizeLoadedState({ camera: { fov: 15 } }).camera.fov, 15);
    assert.equal(sanitizeLoadedState({ camera: { fov: 18 } }).camera.fov, 18);
    assert.equal(sanitizeLoadedState({ camera: { fov: 10 } }).camera.fov, 15);
  });
});
