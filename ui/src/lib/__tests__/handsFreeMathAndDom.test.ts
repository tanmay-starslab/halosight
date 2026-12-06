import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { withDom } from '../../test/domHarness';
import { HandsFreeBridgeController } from '../handsFreeBridge';
import { store } from '../../state/store';
import { Viewport3D } from '../../components/Viewport3D';

// @ts-expect-error -- plain JS portal module without type declarations
import { D2R, matrixFromPose, offAxis, oneEuro, orbitMap, poseFromMatrix, stepToward, symmetric, tiltPose, windowMap } from '../../../../portals/shared/js/headmath.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { arbiter, decideBench, decideQuick, governor, handController, handFeatures, holdGate, labelSmoother, palmRotate, pickJob, pinchGate, pinchZoom, swipeDetector } from '../../../../portals/shared/js/handmath.js';
// @ts-expect-error -- plain JS portal module without type declarations
import { createStudioHostBridge } from '../../../../portals/shared/js/studioHostBridge.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const headctlModuleUrl = pathToFileURL(resolve(REPO_ROOT, 'portals/shared/js/headctl.js')).href;
type HeadCtlModule = {
  state: () => { on: boolean; starting?: boolean };
  _test: {
    drawPose: (s: Record<string, unknown>, v: Record<string, number>) => void;
    setProj: (s: Record<string, unknown>, m: number[]) => void;
    restoreProj: (s: Record<string, unknown>, back?: boolean) => void;
    act: (s: Record<string, unknown>, a: string) => void;
  };
};
async function loadHeadCtl(): Promise<HeadCtlModule> {
  return (await import(headctlModuleUrl)) as HeadCtlModule;
}

function makeLm(cx = 0.5, cy = 0.5, size = 0.2, pinchRatio = 0.8) {
  const pts = Array.from({ length: 21 }, () => ({ x: 1 - cx, y: cy, z: 0 }));
  // Wrist (0) and middle MCP (9) define hand size
  pts[0] = { x: 1 - cx, y: cy + size * 0.5, z: 0 };
  pts[9] = { x: 1 - cx, y: cy - size * 0.5, z: 0 };
  pts[5] = { x: 1 - cx, y: cy, z: 0 };
  pts[13] = { x: 1 - cx, y: cy, z: 0 };
  pts[17] = { x: 1 - cx, y: cy, z: 0 };
  // Thumb tip (4) and index tip (8) define pinch distance = pinchRatio * size
  pts[4] = { x: 1 - cx, y: cy, z: 0 };
  pts[8] = { x: 1 - cx + pinchRatio * size, y: cy, z: 0 };
  return pts;
}

class Vec3 {
  x: number;
  y: number;
  z: number;
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }
  clone() {
    return new Vec3(this.x, this.y, this.z);
  }
  copy(v: Vec3) {
    this.x = v.x;
    this.y = v.y;
    this.z = v.z;
    return this;
  }
  add(v: Vec3) {
    this.x += v.x;
    this.y += v.y;
    this.z += v.z;
    return this;
  }
  sub(v: Vec3) {
    this.x -= v.x;
    this.y -= v.y;
    this.z -= v.z;
    return this;
  }
  distanceTo(v: Vec3) {
    return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
  }
  applyQuaternion(_q: Quat) {
    return this;
  }
  applyAxisAngle(_axis: Vec3, _ang: number) {
    return this;
  }
  crossVectors(a: Vec3, b: Vec3) {
    this.x = a.y * b.z - a.z * b.y;
    this.y = a.z * b.x - a.x * b.z;
    this.z = a.x * b.y - a.y * b.x;
    return this;
  }
  normalize() {
    const l = Math.hypot(this.x, this.y, this.z) || 1;
    this.x /= l;
    this.y /= l;
    this.z /= l;
    return this;
  }
  length() {
    return Math.hypot(this.x, this.y, this.z);
  }
  setLength(l: number) {
    return this.normalize().multiplyScalar(l);
  }
  multiplyScalar(s: number) {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }
  negate() {
    this.x = -this.x;
    this.y = -this.y;
    this.z = -this.z;
    return this;
  }
}

class Quat {
  x = 0;
  y = 0;
  z = 0;
  w = 1;
  clone() {
    const q = new Quat();
    q.x = this.x;
    q.y = this.y;
    q.z = this.z;
    q.w = this.w;
    return q;
  }
  copy(q: Quat) {
    this.x = q.x;
    this.y = q.y;
    this.z = q.z;
    this.w = q.w;
    return this;
  }
  setFromAxisAngle() {
    return this;
  }
  multiply() {
    return this;
  }
}

class Mat4 {
  elements: number[] = new Array<number>(16).fill(0).map((_, i) => (i % 5 === 0 ? 1 : 0));
  fromArray(arr: number[]) {
    this.elements = arr.slice(0, 16);
    return this;
  }
  copy(m: Mat4) {
    this.elements = m.elements.slice();
    return this;
  }
  invert() {
    return this;
  }
}

describe('R20 Hands-Free Math, Worker Auth, HeadCtl & DOM Behavior Suite', () => {
  describe('portals/shared/js/headmath.js', () => {
    it('roundtrips poseFromMatrix(matrixFromPose(...)) across angles and scale', () => {
      const expected = { yaw: 18.5, pitch: -11.25, roll: 6.75, x: 4.2, y: -2.1, z: 55 };
      const m = matrixFromPose(expected, 2.5);
      const got = poseFromMatrix(m);
      assert.ok(got);
      assert.ok(Math.abs(got.yaw - expected.yaw) < 1e-6);
      assert.ok(Math.abs(got.pitch - expected.pitch) < 1e-6);
      assert.ok(Math.abs(got.roll - expected.roll) < 1e-6);
      assert.ok(Math.abs(got.x - expected.x) < 1e-6);
      assert.ok(Math.abs(got.y - expected.y) < 1e-6);
      assert.ok(Math.abs(got.z - expected.z) < 1e-6);
      assert.equal(poseFromMatrix(null), null);
      assert.equal(poseFromMatrix([1, 2, 3]), null);
    });

    it('computes orbitMap, windowMap, offAxis matching symmetric at origin, tiltPose, oneEuro, and stepToward', () => {
      const ref = { yaw: 0, pitch: 0, x: 0, y: 0, z: 50 };
      const p = { yaw: 13, pitch: -8, x: 2.3, y: -1.3, z: 40 };
      const orb = orbitMap(p, ref, { sens: 1, invert: false });
      assert.equal(orb.yaw, 25);
      assert.equal(orb.pitch, -12.5);
      assert.ok(orb.zoom < 1, 'leaning closer zooms in (< 1)');

      const inv = orbitMap(p, ref, { sens: 1, invert: true });
      assert.equal(inv.yaw, -25);
      assert.equal(inv.pitch, 12.5);

      const win = windowMap(p, ref, { sens: 1 });
      assert.ok(Math.abs(win.ex - 0.2) < 1e-6);
      assert.ok(Math.abs(win.ey - -0.1) < 1e-6);
      assert.ok(Math.abs(win.ez - 0.8) < 1e-6);

      const d = 100;
      const fov = 45;
      const h = d * Math.tan((fov * D2R) / 2);
      const sym = symmetric(fov, 1.6, 0.5, 2000);
      const offZero = offAxis({ ex: 0, ey: 0, ez: 1, h, d, aspect: 1.6, near: 0.5, far: 2000 });
      assert.deepEqual(offZero.eye, [0, 0, 0]);
      for (let i = 0; i < 16; i++) {
        assert.ok(Math.abs(offZero.m[i] - sym[i]) < 1e-9);
      }

      const offShifted = offAxis({ ex: 0.25, ey: -0.1, ez: 0.9, h, d, aspect: 1.6, near: 0.5, far: 2000 });
      assert.ok(offShifted.m.every(Number.isFinite));
      assert.ok(offShifted.eye[0] > 0 && offShifted.eye[1] < 0 && offShifted.eye[2] < 0);

      const t0 = tiltPose(10, 20, 0);
      const t90 = tiltPose(10, 20, 90);
      assert.equal(t0.yaw, 20);
      assert.equal(t0.pitch, 10);
      assert.equal(t90.yaw, 10);
      assert.equal(t90.pitch, -20);

      const filt = oneEuro();
      assert.equal(filt.filter(10, 0.1), 10);
      assert.equal(filt.filter(20, 0.05), 10);
      const next = filt.filter(20, 0.2);
      assert.ok(next > 10 && next < 20);
      filt.reset();
      assert.equal(filt.filter(5, 0.01), 5);

      const stepped = stepToward({ a: 0 }, { a: 10 }, 0.016);
      assert.equal(stepped.moved, true);
      assert.ok(stepped.val.a > 0 && stepped.val.a < 10);
      const jumped = stepToward({ a: 0 }, { a: 10 }, 1.2);
      assert.equal(jumped.val.a, 10);
    });
  });

  describe('portals/shared/js/handmath.js', () => {
    it('evaluates handFeatures, gates, swipes, arbiter, pickJob, governor, and handController', () => {
      const lm = makeLm(0.3, 0.4, 0.2, 0.2);
      const feat = handFeatures(lm);
      assert.ok(Math.abs(feat.cx - 0.3) < 1e-6);
      assert.ok(Math.abs(feat.pinch - 0.2) < 1e-6);

      const flatLm = lm.flatMap((p) => [p.x, p.y, p.z]);
      assert.ok(Math.abs(handFeatures(flatLm).cx - 0.3) < 1e-6);

      const sm = labelSmoother({ enter: 3, minScore: 0.5 });
      assert.equal(sm.update('palm', 0.9), 'none');
      assert.equal(sm.update('palm', 0.9), 'none');
      assert.equal(sm.update('palm', 0.9), 'palm');
      assert.equal(sm.update('fist', 0.2), 'palm');

      const pg = pinchGate({ on: 0.3, off: 0.45 });
      assert.equal(pg.update(0.25), true);
      assert.equal(pg.update(0.38), true);
      assert.equal(pg.update(0.5), false);

      const hg = holdGate({ holdMs: 500, cooldownMs: 1500 });
      assert.equal(hg.update('thumb', 1000), null);
      assert.equal(hg.update('thumb', 1500), 'recentre');
      assert.equal(hg.update('thumb', 2500), null);

      const sw = swipeDetector({ vMin: 1.2, dxMin: 0.18, windowMs: 300, cooldownMs: 900 });
      assert.equal(sw.update(0.2, 0.5, 100), null);
      assert.equal(sw.update(0.35, 0.5, 160), null);
      assert.equal(sw.update(0.5, 0.5, 220), 'right');

      const rot = palmRotate(0.1, -0.05, 0.1);
      assert.ok(rot.yaw > 0 && rot.pitch > 0);
      assert.ok(pinchZoom(0.2, 0.25) < 1);

      const arb = arbiter({ handbackMs: 1000 });
      assert.equal(arb.update(true, 1000), 'hand');
      assert.equal(arb.update(false, 1500), 'hand');
      assert.equal(arb.update(false, 2100), 'head');

      assert.deepEqual(pickJob({ face: true, hands: true }, 0, { ctrl: 'hand', mode: 'orbit' }), { hands: true });
      assert.deepEqual(pickJob({ face: true, hands: true }, 3, { ctrl: 'head', mode: 'orbit', probe: 4 }), { hands: true });
      assert.deepEqual(pickJob({ face: true, hands: true }, 1, { ctrl: 'head', mode: 'window', probe: 4 }), { face: true });

      assert.equal(decideQuick({ hasCam: false, touch: true }).def, 'tilt');
      assert.equal(decideBench(20, { touch: false, both: true, tier: 'high' }).fps, 24);
      assert.equal(decideBench(80, { touch: false, both: true, tier: 'mid' }).dropHands, true);

      const gov = governor({ warm: 3, touch: true, both: true, tier: 'mid' });
      assert.equal(gov.update(140), null);
      assert.equal(gov.update(140), null);
      const bench = gov.update(140);
      assert.equal(bench?.tilt, true);

      const ctrl = handController();
      // 3 frames of Thumb_Up held > 500ms fires recentre
      for (let i = 0; i < 3; i++) {
        ctrl.update({ lm: makeLm(0.5, 0.5, 0.2, 0.7), g: 'Thumb_Up', score: 0.9 }, i * 20);
      }
      const held = ctrl.update({ lm: makeLm(0.5, 0.5, 0.2, 0.7), g: 'Thumb_Up', score: 0.9 }, 700);
      assert.equal(held.state, 'hold');
      assert.equal(held.action, 'recentre');
      // Closed fist pauses
      const paused = ctrl.update({ lm: makeLm(0.5, 0.5, 0.2, 0.7), g: 'Closed_Fist', score: 0.9 }, 800);
      assert.equal(paused.state, 'paused');
      // Null frame resets
      assert.equal(ctrl.update(null, 900).state, 'none');
    });
  });

  describe('portals/shared/js/headctl.js orthographic guard, setProj/restoreProj, and swipe event', () => {
    it('guards Window mode against OrthographicCamera NaN and restores origUPM on the patched camera across swaps', async () => {
      await withDom(async ({ document }) => {
        const { _test: headctlTest, state: headctlState } = await loadHeadCtl();
        let perspUpdateCalls = 0;
        let orthoUpdateCalls = 0;
        const perspOrigUPM = function (this: Record<string, unknown>) {
          perspUpdateCalls += 1;
        };
        const orthoOrigUPM = function (this: Record<string, unknown>) {
          orthoUpdateCalls += 1;
        };

        const perspCam = {
          isPerspectiveCamera: true,
          fov: 45,
          aspect: 1.5,
          near: 0.5,
          far: 20000,
          position: new Vec3(0, 0, 100),
          up: new Vec3(0, 1, 0),
          quaternion: new Quat(),
          projectionMatrix: new Mat4(),
          projectionMatrixInverse: new Mat4(),
          updateProjectionMatrix: perspOrigUPM,
          updateMatrixWorld: () => {},
        };

        const orthoCam = {
          isOrthographicCamera: true,
          fov: undefined,
          aspect: undefined,
          left: -120,
          right: 120,
          top: 80,
          bottom: -80,
          zoom: 2,
          near: -20000,
          far: 20000,
          position: new Vec3(0, 0, 100),
          up: new Vec3(0, 1, 0),
          quaternion: new Quat(),
          projectionMatrix: new Mat4(),
          projectionMatrixInverse: new Mat4(),
          updateProjectionMatrix: orthoOrigUPM,
          updateMatrixWorld: () => {},
        };

        const viewer = {
          el: document.body,
          canvas: { isConnected: true },
          THREE: { Vector3: Vec3, Quaternion: Quat, Matrix4: Mat4 },
          camera: perspCam as unknown as typeof perspCam & typeof orthoCam,
          controls: { target: new Vec3(0, 0, 0), dispatchEvent: () => {} },
        };

        const s = {
          viewer,
          mode: 'window',
          base: {
            pos: new Vec3(0, 0, 100),
            up: new Vec3(0, 1, 0),
            q: new Quat(),
            target: new Vec3(0, 0, 0),
          },
          last: null,
          set: null,
          origUPM: null as unknown,
          projCam: null as unknown,
          proj: null as number[] | null,
        };

        // 1. Perspective Window mode patches perspCam
        headctlTest.drawPose(s, { ex: 0.2, ey: -0.1, ez: 0.95 });
        assert.notEqual(perspCam.updateProjectionMatrix, perspOrigUPM);
        assert.ok(perspCam.projectionMatrix.elements.every(Number.isFinite));
        assert.ok(Number.isFinite(perspCam.position.x));

        // 2. Swap to OrthographicCamera while Window mode is active -> must not produce NaN and must restore perspCam
        viewer.camera = orthoCam as unknown as typeof viewer.camera;
        headctlTest.drawPose(s, { ex: 0.3, ey: 0.15, ez: 0.85 });
        assert.equal(perspCam.updateProjectionMatrix, perspOrigUPM, 'perspCam.updateProjectionMatrix must be restored on swap');
        assert.equal(orthoCam.updateProjectionMatrix, orthoOrigUPM, 'orthoCam.updateProjectionMatrix must remain unpatched');
        assert.ok(Number.isFinite(orthoCam.position.x) && Number.isFinite(orthoCam.position.y) && Number.isFinite(orthoCam.position.z));
        assert.ok(orthoCam.projectionMatrix.elements.every(Number.isFinite));
        assert.ok(perspUpdateCalls > 0 && orthoUpdateCalls > 0);

        // 3. Re-patch perspCam, then swap viewer.camera to orthoCam and call restoreProj -> perspCam restored, orthoCam untouched
        viewer.camera = perspCam as unknown as typeof viewer.camera;
        headctlTest.setProj(s, new Array(16).fill(0).map((_, i) => (i % 5 === 0 ? 1 : 0)));
        assert.notEqual(perspCam.updateProjectionMatrix, perspOrigUPM);
        viewer.camera = orthoCam as unknown as typeof viewer.camera;
        headctlTest.restoreProj(s);
        assert.equal(perspCam.updateProjectionMatrix, perspOrigUPM);
        assert.equal(orthoCam.updateProjectionMatrix, orthoOrigUPM);
        assert.equal(headctlState().on, false);
      });
    });

    it('dispatches cancelable cgs:headctl-action for next/prev swipes when #next/#prev buttons are absent', async () => {
      await withDom(async ({ document }) => {
        const { _test: headctlTest } = await loadHeadCtl();
        const actions: string[] = [];
        document.addEventListener('cgs:headctl-action', (ev: Event) => {
          const ce = ev as CustomEvent<{ action?: string }>;
          actions.push(ce.detail?.action ?? '');
          ce.preventDefault();
        });
        const st = document.createElement('p');
        st.className = 'hc-st';
        const box = document.createElement('div');
        box.appendChild(st);
        const s = {
          viewer: { el: document.body },
          box,
        };
        headctlTest.act(s, 'next');
        headctlTest.act(s, 'prev');
        assert.deepEqual(actions, ['next', 'prev']);
        assert.equal(st.textContent, 'Previous sightline');
      });
    });
  });

  describe('portals/shared/js/headworker.js token-authenticated script, WASM & model fetches', () => {
    it('attaches Authorization: Bearer token to importScripts, fetch, and XHR inside the worker', async () => {
      const workerSrc = readFileSync(resolve(REPO_ROOT, 'portals/shared/js/headworker.js'), 'utf8');
      const fetchCalls: Array<{ url: string; auth: string | null }> = [];
      const xhrCalls: Array<{ url: string; auth: string | null }> = [];
      const importedBlobContents: string[] = [];
      const blobs = new Map<string, string>();
      let seq = 0;

      const sandbox: Record<string, unknown> = {
        location: { href: 'http://127.0.0.1:8790/portals/cgm/js/headworker.js', origin: 'http://127.0.0.1:8790' },
        performance: { now: () => 10 },
        URL: (() => {
          class FakeURL extends URL {
            static override createObjectURL(blob: unknown) {
              const u = `blob:http://127.0.0.1:8790/${++seq}`;
              blobs.set(u, (blob as { _text?: string })?._text ?? '');
              return u;
            }
            static override revokeObjectURL(u: string) {
              blobs.delete(u);
            }
          }
          return FakeURL;
        })(),
        Blob: class FakeBlob {
          _text: string;
          constructor(parts: string[]) {
            this._text = parts.join('');
          }
        },
        Headers,
        Request,
        fetch: async (input: string | Request, init?: RequestInit) => {
          const url = typeof input === 'string' ? input : input.url;
          const headers = new Headers(init?.headers ?? (typeof input !== 'string' ? input.headers : undefined));
          fetchCalls.push({ url, auth: headers.get('Authorization') });
          if (url.endsWith('vision_bundle.js')) {
            return {
              ok: true,
              status: 200,
              text: async () => 'self.VisionInstalled = true;',
            };
          }
          return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(4) };
        },
        XMLHttpRequest: class FakeXHR {
          url = '';
          headers = new Map<string, string>();
          status = 200;
          responseText = 'self.WasmHelper = true;';
          open(_method: string, url: string) {
            this.url = url;
          }
          setRequestHeader(k: string, v: string) {
            this.headers.set(k.toLowerCase(), v);
          }
          send() {
            xhrCalls.push({ url: this.url, auth: this.headers.get('authorization') ?? null });
          }
        },
        importScripts: (...urls: string[]) => {
          for (const u of urls) {
            importedBlobContents.push(blobs.get(u) ?? u);
          }
          if (importedBlobContents.some((c) => c.includes('self.VisionInstalled = true'))) {
            (sandbox as Record<string, unknown>).Vision = {
              FilesetResolver: {
                forVisionTasks: async (wasmBase: string) => {
                  (sandbox.importScripts as (...args: string[]) => void)(`${wasmBase}/vision_wasm_internal.js`);
                  await (sandbox.fetch as (u: string) => Promise<unknown>)(`${wasmBase}/vision_wasm_internal.wasm`);
                  return { wasmBase };
                },
              },
              FaceLandmarker: {
                createFromOptions: async (_fs: unknown, opts: { baseOptions: { modelAssetPath: string } }) => {
                  await (sandbox.fetch as (u: string) => Promise<unknown>)(opts.baseOptions.modelAssetPath);
                  return {};
                },
              },
              GestureRecognizer: {
                createFromOptions: async (_fs: unknown, opts: { baseOptions: { modelAssetPath: string } }) => {
                  await (sandbox.fetch as (u: string) => Promise<unknown>)(opts.baseOptions.modelAssetPath);
                  return {};
                },
              },
            };
          }
        },
        postMessage: () => {},
      };
      sandbox.self = sandbox;

      vm.runInNewContext(workerSrc, sandbox);
      const posted: unknown[] = [];
      sandbox.postMessage = (msg: unknown) => posted.push(msg);

      const onmessage = sandbox.onmessage as (ev: { data: Record<string, unknown> }) => Promise<void>;
      await onmessage({
        data: {
          type: 'init',
          base: 'http://127.0.0.1:8790/portals/cgm/vendor/mediapipe/',
          face: true,
          hands: true,
          token: 'launch-tok-123',
        },
      });

      assert.deepEqual({ ...(posted[0] as Record<string, unknown>) }, { type: 'ready', delegate: 'CPU' });
      assert.ok(
        fetchCalls.some((c) => c.url.endsWith('vision_bundle.js') && c.auth === 'Bearer launch-tok-123'),
        'vision_bundle.js fetch must carry Bearer token',
      );
      assert.ok(
        xhrCalls.some((c) => c.url.endsWith('vision_wasm_internal.js') && c.auth === 'Bearer launch-tok-123'),
        'importScripts(wasm js) must carry Bearer token via sync XHR + Blob',
      );
      assert.ok(
        fetchCalls.some((c) => c.url.endsWith('vision_wasm_internal.wasm') && c.auth === 'Bearer launch-tok-123'),
        'wasm fetch must carry Bearer token',
      );
      assert.ok(
        fetchCalls.some((c) => c.url.endsWith('face_landmarker.task') && c.auth === 'Bearer launch-tok-123'),
        'face_landmarker.task fetch must carry Bearer token',
      );
      assert.ok(
        fetchCalls.some((c) => c.url.endsWith('gesture_recognizer.task') && c.auth === 'Bearer launch-tok-123'),
        'gesture_recognizer.task fetch must carry Bearer token',
      );
    });
  });

  describe('HandsFreeBridgeController.mount() DOM interactions, Retry focus, and Viewport3D lifecycle (happy-dom)', () => {
    it('keeps .cgs-hf-card visible and moves focus cleanly on Retry, handles slider/chips/Escape, and clears stale errors', async () => {
      await withDom(async ({ document }) => {
        const posted: Array<Record<string, unknown>> = [];
        const ctrl = new HandsFreeBridgeController({
          postMessage: (m) => posted.push(m),
        });
        const card = ctrl.mount(document.body);
        assert.equal(card.hidden, true);

        // 1. Error state shows fallback box with Retry button focused
        ctrl.handleIncomingState({ active: false, error: 'NotFoundError' });
        assert.equal(card.hidden, false);
        assert.equal(card.classList.contains('is-error'), true);
        const retryBtn = card.querySelector<HTMLButtonElement>('[data-hf-retry]')!;
        const stopBtn = card.querySelector<HTMLButtonElement>('[data-hf-stop]')!;
        retryBtn.focus();
        assert.equal(document.activeElement, retryBtn);

        // 2. Clicking Retry keeps card visible in Starting state and moves focus to stopBtn (never document.body)
        retryBtn.click();
        assert.equal(card.hidden, false, 'card must remain visible while retrying');
        assert.equal(ctrl.getState().starting, true);
        assert.equal(ctrl.getState().error, null);
        assert.equal(card.querySelector<HTMLElement>('[data-hf-ctrl]')?.textContent, 'Starting');
        assert.equal(document.activeElement, stopBtn, 'focus must move to visible stop button instead of dropping to body');
        assert.deepEqual(posted[0], { type: 'cgs-toggle-handsfree' });

        // 3. Transition starting -> active lights up live indicator
        ctrl.handleIncomingState({ active: true, starting: false, ctrl: 'Head', status: 'Look at the centre' });
        assert.equal(card.classList.contains('is-active'), true);
        assert.equal(card.querySelector('[data-hf-dot]')?.classList.contains('is-live'), true);

        // 4. Slider input updates --pc, readout, and config message
        const slider = card.querySelector<HTMLInputElement>('#cgs-hf-sens-input')!;
        slider.value = '2.45';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        assert.equal(ctrl.getState().sensitivity, 2.45);
        assert.equal(card.querySelector('[data-hf-readout]')?.textContent, '2.5x');
        assert.deepEqual(posted[1], { type: 'cgs-handsfree-config', config: { sensitivity: 2.45 } });

        // 5. Chip click toggles mode and aria-pressed
        const winChip = card.querySelector<HTMLButtonElement>('[data-hf-chip="window"]')!;
        winChip.click();
        assert.equal(winChip.getAttribute('aria-pressed'), 'true');
        assert.equal(winChip.classList.contains('is-on'), true);

        // 6. Escape inside card stops tracking and clears card
        card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(ctrl.getState().active, false);
        assert.equal(card.hidden, true);
        assert.ok(posted.some((m) => m.type === 'cgs-handsfree-stop'));

        // 7. Explicit error: null clears stale error when active is false
        ctrl.handleIncomingState({ active: false, error: 'NotAllowedError' });
        assert.ok(ctrl.getState().error);
        ctrl.handleIncomingState({ active: false, error: null });
        assert.equal(ctrl.getState().error, null);
        assert.equal(card.hidden, true);
      });
    });

    it('stops HandsFree on Viewport3D.setPaneVisible(false) and object reload, and bridges cgs-step-sightline', async () => {
      await withDom(async ({ window, document }) => {
        const vp = new Viewport3D();
        document.body.appendChild(vp.el);
        const posted: Array<Record<string, unknown>> = [];
        const priv = vp as unknown as {
          iframeReady: boolean;
          handsFreeBridge: HandsFreeBridgeController | null;
          postRaw: (p: Record<string, unknown>) => void;
          scheduleReload: () => void;
          handleMessage: (ev: MessageEvent) => void;
          isTrustedIframeMessage: () => boolean;
        };
        priv.iframeReady = true;
        priv.postRaw = (p) => posted.push(p);
        priv.isTrustedIframeMessage = () => true;

        const bridge = new HandsFreeBridgeController({
          postMessage: (m) => posted.push(m),
          onActiveChange: (active) => store.patch({ handsFree: active }),
        });
        bridge.mount(vp.el);
        priv.handsFreeBridge = bridge;

        // Start tracking, then hide pane -> must stop Hands-Free
        bridge.handleIncomingState({ active: true, starting: false, ctrl: 'Head' });
        assert.equal(vp.isHandsFreeActiveOrOpen(), true);
        assert.equal(store.get().handsFree, true);

        vp.setPaneVisible(false);
        assert.equal(bridge.getState().active, false);
        assert.equal(store.get().handsFree, false);
        assert.ok(posted.some((m) => m.type === 'cgs-handsfree-stop'));
        assert.ok(posted.some((m) => m.type === 'cgs:set-render-paused' && m.paused === true));

        // Put bridge in error state, trigger scheduleReload() -> must clear stale error
        posted.length = 0;
        bridge.handleIncomingState({ active: false, error: 'NotFoundError' });
        assert.equal(vp.isHandsFreeActiveOrOpen(), true);
        priv.scheduleReload();
        assert.equal(bridge.getState().error, null);
        assert.equal(vp.isHandsFreeActiveOrOpen(), false);

        // Sightline swipe message from iframe dispatches cgs:step-sightline on window
        const deltas: number[] = [];
        window.addEventListener('cgs:step-sightline', (ev) => {
          deltas.push((ev as unknown as CustomEvent<{ delta: number }>).detail.delta);
        });
        priv.handleMessage({ data: { type: 'cgs-step-sightline', delta: 1 } } as MessageEvent);
        priv.handleMessage({ data: { type: 'cgs-step-sightline', delta: -1 } } as MessageEvent);
        assert.deepEqual(deltas, [1, -1]);

        vp.dispose();
      });
    });

    it('studioHostBridge brings local3d to full Hands-Free state/config/swipe/pause parity', async () => {
      await withDom(({ document }) => {
        const sent: Array<Record<string, unknown>> = [];
        const calls: string[] = [];
        const headBtn = document.createElement('button');
        headBtn.id = 'v3-head';
        headBtn.setAttribute('aria-pressed', 'true');
        document.body.appendChild(headBtn);

        const winAny = window as unknown as Record<string, unknown>;
        winAny.__cgsHeadCtl = {
          configure: (cfg: unknown) => calls.push(`configure:${JSON.stringify(cfg)}`),
          recenter: () => calls.push('recenter'),
          stop: () => {
            calls.push('stop');
            headBtn.setAttribute('aria-pressed', 'false');
          },
        };

        const bridge = createStudioHostBridge({
          getViewer: () => ({ setPreset: (p: string) => calls.push(`preset:${p}`), setRenderPaused: () => {} }),
          getStageEl: () => null,
          postToParent: (m: Record<string, unknown>) => sent.push(m),
          isCancelled: () => false,
        });

        assert.equal(bridge.handleStudioMessage({ type: 'cgs-handsfree-config', config: { invert: true } }), true);
        assert.equal(bridge.handleStudioMessage({ type: 'cgs-handsfree-recenter' }), true);
        assert.equal(bridge.handleStudioMessage({ type: 'cgs-handsfree-stop' }), true);
        assert.ok(calls.includes('configure:{"invert":true}'));
        assert.ok(calls.includes('recenter'));
        assert.ok(calls.includes('stop'));
        assert.equal(headBtn.getAttribute('aria-pressed'), 'false');
        assert.ok(sent.some((m) => m.type === 'cgs-handsfree-state' && m.active === false));

        document.dispatchEvent(new CustomEvent('cgs:headctl-state', { detail: { active: true, starting: false, ctrl: 'Head' } }));
        assert.ok(sent.some((m) => m.type === 'cgs-handsfree-state' && m.active === true && m.ctrl === 'Head'));

        const swipeEv = new CustomEvent('cgs:headctl-action', { detail: { action: 'next' }, cancelable: true });
        document.dispatchEvent(swipeEv);
        assert.equal(swipeEv.defaultPrevented, true);
        assert.ok(sent.some((m) => m.type === 'cgs-step-sightline' && m.delta === 1));

        assert.equal(bridge.handleStudioMessage({ type: 'cgs:set-render-paused', paused: true }), true);
        bridge.disposeHandsFree();
        delete winAny.__cgsHeadCtl;
      });
    });
  });
});
