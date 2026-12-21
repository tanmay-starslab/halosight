import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { withDom } from '../../test/domHarness';
import {
  HANDS_FREE_SENS_DEFAULT,
  HandsFreeBridgeController,
  createEmaDamper,
  createOneEuroFilter,
  mapHandsFreeError,
} from '../handsFreeBridge';

// @ts-expect-error -- plain JS portal module without type declarations
import { oneEuro } from '../../../../portals/shared/js/headmath.js';

const REPO_ROOT = resolve(process.cwd(), '..');
const headctlModuleUrl = pathToFileURL(resolve(REPO_ROOT, 'portals/shared/js/headctl.js')).href;

type HeadCtlModule = {
  isTilt: () => boolean;
  toggle: (viewer: Record<string, unknown>, btn: HTMLElement | null) => void;
  stop: (msg?: string) => void;
  configure: (opts?: Record<string, unknown>) => boolean;
  recenter: () => boolean;
  state: () => {
    on: boolean;
    starting?: boolean;
    tracks?: number;
    mode?: string;
    calibrated?: boolean;
    pose?: Record<string, number> | null;
  };
  _test: {
    sanitizePose: (raw: unknown) => Record<string, number> | null;
    drawPose: (s: Record<string, unknown>, v: unknown) => void;
    setProj: (s: Record<string, unknown>, m: unknown) => void;
    restoreProj: (s: Record<string, unknown>, back?: boolean) => void;
    handMove: (s: Record<string, unknown>, o: unknown) => void;
    stepHandBase: (s: Record<string, unknown>, dt: number) => boolean;
    onPose: (s: Record<string, unknown>, raw: unknown, tMs: number) => void;
    calibrate: (s: Record<string, unknown>) => void;
    release: (s: Record<string, unknown>) => void;
  };
};

let headctlSeq = 0;
async function loadHeadCtlFresh(): Promise<HeadCtlModule> {
  return (await import(`${headctlModuleUrl}?audit=${++headctlSeq}`)) as HeadCtlModule;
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
  dot(v: Vec3) {
    return this.x * v.x + this.y * v.y + this.z * v.z;
  }
  distanceTo(v: Vec3) {
    return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z);
  }
  length() {
    return Math.hypot(this.x, this.y, this.z);
  }
  angleTo(v: Vec3) {
    const denom = this.length() * v.length();
    if (!denom) return 0;
    const c = Math.max(-1, Math.min(1, this.dot(v) / denom));
    return Math.acos(c);
  }
  normalize() {
    const l = this.length() || 1;
    this.x /= l;
    this.y /= l;
    this.z /= l;
    return this;
  }
  multiplyScalar(s: number) {
    this.x *= s;
    this.y *= s;
    this.z *= s;
    return this;
  }
  setLength(l: number) {
    return this.normalize().multiplyScalar(l);
  }
  negate() {
    this.x = -this.x;
    this.y = -this.y;
    this.z = -this.z;
    return this;
  }
  crossVectors(a: Vec3, b: Vec3) {
    this.x = a.y * b.z - a.z * b.y;
    this.y = a.z * b.x - a.x * b.z;
    this.z = a.x * b.y - a.y * b.x;
    return this;
  }
  applyAxisAngle(axis: Vec3, angle: number) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const d = this.dot(axis);
    const cx = axis.y * this.z - axis.z * this.y;
    const cy = axis.z * this.x - axis.x * this.z;
    const cz = axis.x * this.y - axis.y * this.x;
    this.x = this.x * c + cx * s + axis.x * d * (1 - c);
    this.y = this.y * c + cy * s + axis.y * d * (1 - c);
    this.z = this.z * c + cz * s + axis.z * d * (1 - c);
    return this;
  }
  applyQuaternion(_q: Quat) {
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
  setFromRotationMatrix() {
    return this;
  }
  multiply() {
    return this;
  }
}

class Mat4 {
  elements: number[] = Array.from({ length: 16 }, (_, i) => (i % 5 === 0 ? 1 : 0));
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
  lookAt() {
    return this;
  }
}

function makeViewer(document: Document) {
  const cam = {
    isPerspectiveCamera: true,
    parent: {},
    fov: 45,
    aspect: 1.5,
    near: 0.5,
    far: 2000,
    position: new Vec3(0, 0, 100),
    up: new Vec3(0, 1, 0),
    quaternion: new Quat(),
    projectionMatrix: new Mat4(),
    projectionMatrixInverse: new Mat4(),
    updateProjectionMatrix() {},
    updateMatrixWorld() {},
    lookAt() {},
  };
  const canvas = document.createElement('canvas');
  document.body.appendChild(canvas);
  document.body.dataset.tab = '3d';
  const btn = document.createElement('button');
  btn.id = 'v3-head';
  btn.setAttribute('aria-pressed', 'false');
  document.body.appendChild(btn);
  return {
    viewer: {
      el: document.body,
      canvas,
      THREE: { Vector3: Vec3, Quaternion: Quat, Matrix4: Mat4 },
      camera: cam,
      controls: {
        target: new Vec3(0, 0, 0),
        minDistance: 10,
        maxDistance: 500,
        dispatchEvent() {},
      },
    },
    btn,
  };
}

async function flushMicrotasks(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

function installGlobal(
  key: string,
  value: unknown,
): () => void {
  const g = globalThis as Record<string, unknown>;
  const had = Object.prototype.hasOwnProperty.call(g, key);
  const desc = Object.getOwnPropertyDescriptor(g, key);
  Object.defineProperty(g, key, {
    value,
    configurable: true,
    writable: true,
  });
  return () => {
    if (had && desc) {
      Object.defineProperty(g, key, desc);
    } else {
      delete g[key];
    }
  };
}

describe('R8 Track 7 Hands-Free Audit & Hardening', () => {
  describe('HandsFreeBridgeController hardening', () => {
    it('removes all DOM listeners on dispose() so retained cards cannot fire postMessage or mutate state', async () => {
      await withDom(({ document }) => {
        const posted: Array<Record<string, unknown>> = [];
        const seen: boolean[] = [];
        const ctrl = new HandsFreeBridgeController({
          postMessage: (m) => posted.push(m),
        });
        ctrl.subscribe((s) => seen.push(s.active));
        const card = ctrl.mount(document.body);
        ctrl.handleIncomingState({ active: true, starting: false, ctrl: 'Head' });
        posted.length = 0;
        seen.length = 0;

        ctrl.dispose();
        assert.equal(card.isConnected, false);
        assert.ok(posted.some((m) => m.type === 'cgs-handsfree-stop'));

        posted.length = 0;
        seen.length = 0;

        // Interact with every control on the retained detached card
        card.querySelector<HTMLButtonElement>('[data-hf-recenter]')?.click();
        card.querySelector<HTMLButtonElement>('[data-hf-stop]')?.click();
        card.querySelector<HTMLButtonElement>('[data-hf-retry]')?.click();
        card.querySelector<HTMLButtonElement>('[data-hf-dismiss]')?.click();
        for (const chip of card.querySelectorAll<HTMLButtonElement>('[data-hf-chip]')) {
          chip.click();
        }
        const slider = card.querySelector<HTMLInputElement>('#cgs-hf-sens-input')!;
        slider.value = '2.9';
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

        assert.equal(posted.length, 0, 'detached card listeners must be removed on dispose()');
        assert.equal(seen.length, 0, 'subscribers must be cleared on dispose()');
        assert.equal(ctrl.getState().sensitivity, HANDS_FREE_SENS_DEFAULT);

        // dispose() must be idempotent and allow clean re-mount
        ctrl.dispose();
        const remounted = ctrl.mount(document.body);
        assert.equal(remounted.isConnected, true);
        remounted.querySelector<HTMLButtonElement>('[data-hf-recenter]')?.click();
        assert.deepEqual(posted, [{ type: 'cgs-handsfree-recenter' }]);
        ctrl.dispose();
      });
    });

    it('ignores malformed payloads and isolates throwing host/subscriber callbacks', async () => {
      await withDom(({ document }) => {
        let shouldThrow = false;
        const ctrl = new HandsFreeBridgeController({
          postMessage: () => {
            if (shouldThrow) throw new Error('iframe detached');
          },
          onActiveChange: () => {
            if (shouldThrow) throw new Error('host callback boom');
          },
        });

        ctrl.mount(document.body);
        // Malformed payloads must not throw
        ctrl.handleIncomingState(null as unknown as Record<string, unknown>);
        ctrl.handleIncomingState(undefined as unknown as Record<string, unknown>);
        ctrl.handleIncomingState('bad' as unknown as Record<string, unknown>);
        ctrl.updateConfig(null as unknown as Record<string, unknown>);
        ctrl.updateConfig(undefined as unknown as Record<string, unknown>);

        // Throwing subscriber must not stop other subscribers
        let healthyCalled = 0;
        ctrl.subscribe(() => {
          throw new Error('subscriber boom');
        });
        ctrl.subscribe(() => {
          healthyCalled += 1;
        });

        ctrl.handleIncomingState({ active: true, starting: false, ctrl: 'Head' });
        assert.equal(healthyCalled, 1);

        // Throwing postMessage / onActiveChange must not break toggle/recenter/updateConfig/stop/dispose
        shouldThrow = true;
        ctrl.recenter();
        ctrl.updateConfig({ invert: true });
        ctrl.stop();
        assert.equal(ctrl.getState().active, false);
        assert.equal(ctrl.getState().starting, false);

        ctrl.toggle();
        assert.equal(ctrl.getState().active, false);
        assert.equal(ctrl.getState().starting, false);
        assert.match(ctrl.getState().error ?? '', /unavailable/i);

        ctrl.handleIncomingState({ active: true, starting: false });
        ctrl.dispose();
        assert.equal(ctrl.getState().active, false);
        assert.equal(document.querySelector('[data-handsfree-card]'), null);
      });
    });

    it('maps NotReadableError/AbortError/non-strings and sanitizes One-Euro & EMA extremes', () => {
      assert.match(mapHandsFreeError(null), /could not start/i);
      assert.match(mapHandsFreeError(undefined), /could not start/i);
      assert.match(mapHandsFreeError(42 as unknown as string), /could not start/i);
      assert.match(mapHandsFreeError('NotReadableError'), /busy or could not start/i);
      assert.match(mapHandsFreeError('AbortError'), /busy or could not start/i);
      assert.match(mapHandsFreeError('TrackStartError'), /busy or could not start/i);
      assert.match(mapHandsFreeError('SecurityError'), /permission denied/i);

      const f = createOneEuroFilter({
        minCutoff: Number.NaN,
        beta: -5,
        dCutoff: 0,
        maxDtSec: Number.POSITIVE_INFINITY,
      });
      assert.equal(f.filter(10, 1.0), 10);
      assert.equal(f.filter(Number.NaN, 1.02), 10);
      assert.equal(f.filter(20, Number.POSITIVE_INFINITY), 10);
      const afterHuge = f.filter(1e308, 1.04);
      assert.ok(Number.isFinite(afterHuge));
      const afterNegHuge = f.filter(-1e308, 1.05);
      assert.ok(Number.isFinite(afterNegHuge));
      const recovered = f.filter(12, 1.07);
      assert.ok(Number.isFinite(recovered));

      const damper = createEmaDamper({
        tauSec: Number.NaN,
        snapThreshold: -1,
        maxDtSec: Number.NaN,
      });
      const clampedInit = damper.step({ yaw: 99999, pitch: -99999, zoom: -5 }, 0.016);
      assert.deepEqual(clampedInit.value, { yaw: 360, pitch: -360, zoom: 0.05 });
      const ignoredNull = damper.step(null as unknown as { yaw: number; pitch: number; zoom: number }, 0.016);
      assert.equal(ignoredNull.moved, false);
      assert.deepEqual(ignoredNull.value, { yaw: 360, pitch: -360, zoom: 0.05 });
      const clampedHuge = damper.step({ yaw: 500, pitch: -500, zoom: 1000 }, 0.016);
      assert.ok(clampedHuge.value.yaw <= 360 && clampedHuge.value.pitch >= -360);
      assert.ok(clampedHuge.value.zoom >= 0.05 && clampedHuge.value.zoom <= 20);
    });
  });

  describe('portals/shared/js/headctl.js hardening & parity', () => {
    it('keeps portals/cgm/js/headctl.js in exact parity with shared/js/headctl.js (minus cache buster)', () => {
      const shared = readFileSync(resolve(REPO_ROOT, 'portals/shared/js/headctl.js'), 'utf8');
      const cgm = readFileSync(resolve(REPO_ROOT, 'portals/cgm/js/headctl.js'), 'utf8');
      assert.equal(cgm, shared.replace(/\?v=20261124c/g, ''));
    });

    it('sanitizes NaN/Inf/extreme poses and guards orbit/window/hand matrices', async () => {
      await withDom(async ({ document }) => {
        const H = await loadHeadCtlFresh();
        const T = H._test;

        // sanitizePose rejects non-finite and clamps extremes
        assert.equal(T.sanitizePose(null), null);
        assert.equal(T.sanitizePose({ yaw: Number.NaN, pitch: 0, x: 0, y: 0, z: 50 }), null);
        assert.equal(T.sanitizePose({ yaw: 0, pitch: Number.POSITIVE_INFINITY, x: 0, y: 0, z: 50 }), null);
        assert.equal(T.sanitizePose({ yaw: 0, pitch: 0, x: 0, y: 0, z: Number.NEGATIVE_INFINITY }), null);
        assert.deepEqual(
          T.sanitizePose({ yaw: 999, pitch: -999, roll: Number.NaN, x: 5000, y: -5000, z: -10 }),
          { yaw: 180, pitch: -180, roll: 0, x: 200, y: -200, z: 1 },
        );
        assert.equal(T.sanitizePose({ yaw: 0, pitch: 0, x: 0, y: 0, z: 99999 })?.z, 500);

        // onPose drops NaN/Inf and sub-0.1 ms duplicates without poisoning filters or ref
        const { viewer } = makeViewer(document);
        const s: Record<string, unknown> = {
          viewer,
          mode: 'orbit',
          sens: 1,
          invert: false,
          ctrl: 'head',
          ref: null,
          cal: [],
          calT: 0,
          base: null,
          set: null,
          last: null,
          lastPoseT: null,
          lastSeen: 0,
          filt: ['yaw', 'pitch', 'x', 'y', 'z'].map(() => oneEuro()),
        };
        T.onPose(s, { yaw: Number.NaN, pitch: 0, x: 0, y: 0, z: 50 }, 100);
        assert.equal((s.cal as unknown[]).length, 0);
        T.onPose(s, { yaw: 10, pitch: 5, x: 1, y: -1, z: 45 }, 1000);
        T.onPose(s, { yaw: 180, pitch: 90, x: 100, y: 100, z: 200 }, 1000.01);
        T.onPose(s, { yaw: 12, pitch: 6, x: 1, y: -1, z: 45 }, 1050);
        assert.equal((s.cal as unknown[]).length, 3);
        s.calT = performance.now() - 1000;
        T.calibrate(s);
        assert.ok(s.ref && Object.values(s.ref as Record<string, number>).every(Number.isFinite));
        assert.ok((s.ref as Record<string, number>).yaw < 20);

        // drawPose in orbit mode ignores NaN/Inf/non-positive zoom and clamps extreme finite values
        s.mode = 'orbit';
        s.base = { pos: new Vec3(0, 0, 100), up: new Vec3(0, 1, 0), q: new Quat(), target: new Vec3(0, 0, 0) };
        (viewer.controls as Record<string, unknown>).minDistance = Number.NaN;
        (viewer.controls as Record<string, unknown>).maxDistance = undefined;
        T.drawPose(s, { yaw: Number.NaN, pitch: 0, zoom: 1 });
        assert.ok(Number.isFinite(viewer.camera.position.z));
        T.drawPose(s, { yaw: 0, pitch: 0, zoom: 0 });
        T.drawPose(s, { yaw: 0, pitch: 0, zoom: -2 });
        T.drawPose(s, { yaw: 9999, pitch: -9999, zoom: 9999 });
        assert.ok(Number.isFinite(viewer.camera.position.x));
        assert.ok(Number.isFinite(viewer.camera.position.y));
        assert.ok(Number.isFinite(viewer.camera.position.z));

        // drawPose in window mode ignores ez<=0, NaN, invalid fov, and invalid setProj matrices
        s.mode = 'window';
        s.last = null;
        T.drawPose(s, { ex: Number.NaN, ey: 0, ez: 1 });
        T.drawPose(s, { ex: 0, ey: 0, ez: 0 });
        T.drawPose(s, { ex: 500, ey: -500, ez: 500 });
        assert.ok(viewer.camera.projectionMatrix.elements.every(Number.isFinite));
        const prevElements = viewer.camera.projectionMatrix.elements.slice();
        T.setProj(s, [Number.NaN, ...Array.from({ length: 15 }, () => 0)]);
        assert.deepEqual(viewer.camera.projectionMatrix.elements, prevElements);
        T.setProj(s, [1, 2, 3]);
        assert.deepEqual(viewer.camera.projectionMatrix.elements, prevElements);
        viewer.camera.fov = 180;
        s.last = null;
        T.drawPose(s, { ex: 0.2, ey: 0.1, ez: 1.0 });
        assert.ok(Number.isFinite(viewer.camera.position.x));
        T.restoreProj(s);

        // handMove & stepHandBase ignore NaN/Inf/negative zoom and collinear pole axes (drawPose orbit too)
        s.mode = 'orbit';
        s.base = { pos: new Vec3(0, 100, 0), up: new Vec3(0, 1, 0), q: new Quat(), target: new Vec3(0, 0, 0) };
        s.last = null;
        T.drawPose(s, { yaw: 10, pitch: 20, zoom: 1 });
        assert.ok(
          Number.isFinite(viewer.camera.position.x) &&
            Number.isFinite(viewer.camera.position.y) &&
            Number.isFinite(viewer.camera.position.z),
        );
        s.handRem = null;
        T.handMove(s, { yaw: Number.NaN, pitch: Number.POSITIVE_INFINITY, zoom: -1 });
        assert.equal(s.handRem, null);
        T.handMove(s, { yaw: 0, pitch: 0, zoom: 0 });
        assert.equal(s.handRem, null);
        T.handMove(s, { yaw: 9999, pitch: -9999, zoom: 1e12 });
        const rem = s.handRem as unknown as { yaw: number; pitch: number; logZ: number };
        assert.ok(rem && Math.abs(rem.yaw) <= 360 && Math.abs(rem.pitch) <= 360 && Math.abs(rem.logZ) <= 8);
        T.stepHandBase(s, 0.016);
        assert.ok(Number.isFinite((s.base as { pos: Vec3 }).pos.x));
        assert.ok(Number.isFinite((s.base as { pos: Vec3 }).pos.y));
        assert.ok(Number.isFinite((s.base as { pos: Vec3 }).pos.z));
      });
    });

    it('falls back gracefully on missing matchMedia, missing mediaDevices, enumerateDevices errors, and permission denials', async () => {
      await withDom(async ({ document }) => {
        const restoreMatchMedia = installGlobal('matchMedia', undefined);
        const restoreNav = installGlobal('navigator', {});
        const unhandled: unknown[] = [];
        const onUnhandled = (e: unknown) => unhandled.push(e);
        process.on('unhandledRejection', onUnhandled);
        try {
          const H = await loadHeadCtlFresh();
          assert.equal(H.isTilt(), false);

          const { viewer, btn } = makeViewer(document);
          const events: Array<Record<string, unknown>> = [];
          document.addEventListener('cgs:headctl-state', (ev) => {
            events.push((ev as CustomEvent<Record<string, unknown>>).detail);
          });

          // 1. Missing navigator.mediaDevices -> unsupported fallback
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.equal(H.state().on, false);
          assert.equal(btn.getAttribute('aria-pressed'), 'false');
          assert.match(String(events.at(-1)?.error ?? ''), /cannot run camera control/i);

          // 2. Synchronous throw from enumerateDevices + NotAllowedError from getUserMedia
          installGlobal('navigator', {
            mediaDevices: {
              enumerateDevices: () => {
                throw new Error('policy blocked');
              },
              getUserMedia: async () => {
                const err = new Error('denied');
                err.name = 'NotAllowedError';
                throw err;
              },
            },
          });
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.equal(H.state().on, false);
          assert.equal(btn.getAttribute('aria-pressed'), 'false');
          assert.match(String(events.at(-1)?.error ?? ''), /permission denied/i);

          // 3. NotReadableError -> busy message
          installGlobal('navigator', {
            mediaDevices: {
              enumerateDevices: async () => [{ kind: 'videoinput' }],
              getUserMedia: async () => {
                const err = new Error('busy');
                err.name = 'NotReadableError';
                throw err;
              },
            },
          });
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.match(String(events.at(-1)?.error ?? ''), /could not start/i);

          // 4. Stream with zero video tracks -> stops returned tracks and flashes No camera found
          let audioStopped = false;
          installGlobal('navigator', {
            mediaDevices: {
              enumerateDevices: async () => [{ kind: 'videoinput' }],
              getUserMedia: async () => ({
                getVideoTracks: () => [],
                getTracks: () => [{ readyState: 'live', stop: () => { audioStopped = true; } }],
              }),
            },
          });
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.equal(audioStopped, true);
          assert.match(String(events.at(-1)?.error ?? ''), /no camera found/i);
          H.stop();

          assert.equal(unhandled.length, 0, 'no unhandled promise rejections allowed');
        } finally {
          process.off('unhandledRejection', onUnhandled);
          restoreNav();
          restoreMatchMedia();
        }
      });
    });

    it('stops tracks immediately if stop() happens during getUserMedia, cancels RAF/VFC, terminates worker, and handles mainTracker rejection', async () => {
      await withDom(async ({ window, document }) => {
        const restoreMatchMedia = installGlobal('matchMedia', () => ({ matches: false }));
        const cancelledRafs: number[] = [];
        const restoreRaf = installGlobal('requestAnimationFrame', () => 77);
        const restoreCaf = installGlobal('cancelAnimationFrame', (id: number) => cancelledRafs.push(id));
        const unhandled: unknown[] = [];
        const onUnhandled = (e: unknown) => unhandled.push(e);
        process.on('unhandledRejection', onUnhandled);

        let resolveGum!: (stream: unknown) => void;
        let stoppedTracks = 0;
        let workerCreated = 0;
        const restoreWorker = installGlobal('Worker', class FakeWorker {
          onmessage: unknown = null;
          onerror: unknown = null;
          constructor() {
            workerCreated += 1;
          }
          postMessage() {}
          terminate() {}
        });
        const restoreOffscreen = installGlobal('OffscreenCanvas', class FakeOffscreen {});
        const restoreBitmap = installGlobal('createImageBitmap', async () => ({ close() {} }));
        const restoreNav = installGlobal('navigator', {
          mediaDevices: {
            enumerateDevices: async () => [{ kind: 'videoinput' }],
            getUserMedia: () =>
              new Promise((res) => {
                resolveGum = res;
              }),
          },
        });

        try {
          const H = await loadHeadCtlFresh();
          const { viewer, btn } = makeViewer(document);

          // Start camera, then cancel while getUserMedia promise is still pending
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.equal(H.state().starting, true);
          H.stop();
          assert.equal(H.state().on, false);

          // Now getUserMedia resolves late -> must immediately stop tracks and never spawn worker
          resolveGum({
            getVideoTracks: () => [{ readyState: 'live' }],
            getTracks: () => [{ readyState: 'live', stop: () => { stoppedTracks += 1; } }],
          });
          await flushMicrotasks();
          assert.equal(stoppedTracks, 1, 'late-resolving stream track must be stopped immediately');
          assert.equal(workerCreated, 0, 'worker must not be created after stop()');

          // release() must execute every cleanup even if one callback or track.stop() throws
          let vfcCancelled = 0;
          let track2Stopped = false;
          let workerTerminated = false;
          let videoPaused = false;
          let videoRemoved = false;
          let cleanupRan = false;
          const fakeWorker = {
            onmessage: () => {},
            onerror: () => {},
            terminate: () => {
              workerTerminated = true;
            },
          };
          H._test.release({
            offs: [
              () => {
                throw new Error('cleanup boom');
              },
              () => {
                cleanupRan = true;
              },
            ],
            raf: 11,
            camRafId: 22,
            vfcId: 33,
            stream: {
              getTracks: () => [
                {
                  stop: () => {
                    throw new Error('track boom');
                  },
                },
                {
                  stop: () => {
                    track2Stopped = true;
                  },
                },
              ],
            },
            video: {
              srcObject: {},
              pause: () => {
                videoPaused = true;
              },
              remove: () => {
                videoRemoved = true;
              },
              cancelVideoFrameCallback: (id: number) => {
                vfcCancelled = id;
              },
            },
            worker: fakeWorker,
            viewer,
          });
          assert.equal(cleanupRan, true);
          assert.ok(cancelledRafs.includes(11) && cancelledRafs.includes(22));
          assert.equal(vfcCancelled, 33);
          assert.equal(track2Stopped, true);
          assert.equal(workerTerminated, true);
          assert.equal(fakeWorker.onmessage, null);
          assert.equal(fakeWorker.onerror, null);
          assert.equal(videoPaused, true);
          assert.equal(videoRemoved, true);

          // Main-thread fallback (no OffscreenCanvas) handles rejected HeadTrack without unhandled rejection
          installGlobal('OffscreenCanvas', undefined);
          let headTrackCalls = 0;
          const origCreateEl = document.createElement.bind(document);
          document.createElement = ((tag: string) => {
            const el = origCreateEl(tag);
            if (tag === 'video') {
              let srcObj: unknown = null;
              Object.defineProperty(el, 'srcObject', {
                get: () => srcObj,
                set: (v) => { srcObj = v; },
                configurable: true,
              });
              Object.defineProperty(el, 'play', {
                value: async () => {},
                configurable: true,
              });
              Object.defineProperty(el, 'pause', {
                value: () => {},
                configurable: true,
              });
            }
            return el;
          }) as typeof document.createElement;
          (window as unknown as Record<string, unknown>).Vision = {};
          (window as unknown as Record<string, unknown>).HeadTrack = async () => {
            headTrackCalls += 1;
            throw new Error('model load failed');
          };
          let fallbackTrackStopped = 0;
          installGlobal('navigator', {
            mediaDevices: {
              enumerateDevices: async () => [{ kind: 'videoinput' }],
              getUserMedia: async () => ({
                getVideoTracks: () => [{ readyState: 'live' }],
                getTracks: () => [{ readyState: 'live', stop: () => { fallbackTrackStopped += 1; } }],
              }),
            },
          });
          const H2 = await loadHeadCtlFresh();
          try {
            H2.toggle(viewer, btn);
            await flushMicrotasks(10);
            assert.equal(headTrackCalls, 1, 'mainTracker must actually invoke HeadTrack');
            assert.equal(fallbackTrackStopped, 1, 'track must be stopped after HeadTrack rejection');
            assert.equal(H2.state().on, false);
            assert.equal(unhandled.length, 0, 'mainTracker rejection must not escape unhandled');

            // Live main-thread session: configure({ sensitivity: null }) must not coerce null -> 0.25,
            // and stop() must cancel queued camera RAF and stop tracks.
            const liveEvents: Array<Record<string, unknown>> = [];
            document.addEventListener('cgs:headctl-state', (ev) => {
              liveEvents.push((ev as CustomEvent<Record<string, unknown>>).detail);
            });
            let liveStopped = 0;
            (window as unknown as Record<string, unknown>).HeadTrack = async (d: { type?: string }) =>
              d.type === 'init' ? { type: 'ready', delegate: 'CPU' } : null;
            installGlobal('navigator', {
              mediaDevices: {
                enumerateDevices: async () => [{ kind: 'videoinput' }],
                getUserMedia: async () => ({
                  getVideoTracks: () => [{ readyState: 'live' }],
                  getTracks: () => [{ readyState: 'live', stop: () => { liveStopped += 1; } }],
                }),
              },
            });
            H2.toggle(viewer, btn);
            await flushMicrotasks(10);
            assert.equal(H2.state().on, true);
            assert.equal(H2.configure({ sensitivity: null }), true);
            assert.equal(liveEvents.at(-1)?.sensitivity, 1);
            H2.stop();
            assert.equal(liveStopped, 1);
            assert.ok(cancelledRafs.includes(77), 'stop() must cancel queued camera RAF');
          } finally {
            document.createElement = origCreateEl;
            H2.stop();
            delete (window as unknown as Record<string, unknown>).Vision;
            delete (window as unknown as Record<string, unknown>).HeadTrack;
          }
        } finally {
          process.off('unhandledRejection', onUnhandled);
          restoreNav();
          restoreBitmap();
          restoreOffscreen();
          restoreWorker();
          restoreCaf();
          restoreRaf();
          restoreMatchMedia();
        }
      });
    });

    it('cleans up pending tilt permission/orientation listeners on stop() without unhandled rejections', async () => {
      await withDom(async ({ window, document }) => {
        const restoreMatchMedia = installGlobal('matchMedia', (q: string) => ({
          matches: q.includes('coarse'),
        }));
        const restoreNav = installGlobal('navigator', {
          hardwareConcurrency: 2,
          mediaDevices: { enumerateDevices: async () => [] },
        });
        const unhandled: unknown[] = [];
        const onUnhandled = (e: unknown) => unhandled.push(e);
        process.on('unhandledRejection', onUnhandled);
        const origAdd = globalThis.addEventListener;
        const origRemove = globalThis.removeEventListener;
        const added = new Set<EventListenerOrEventListenerObject>();
        installGlobal('addEventListener', (type: string, fn: EventListenerOrEventListenerObject) => {
          if (type === 'deviceorientation') added.add(fn);
          return origAdd?.call(globalThis, type, fn);
        });
        installGlobal('removeEventListener', (type: string, fn: EventListenerOrEventListenerObject) => {
          if (type === 'deviceorientation') added.delete(fn);
          return origRemove?.call(globalThis, type, fn);
        });
        try {
          const winAny = window as unknown as Record<string, unknown>;
          // 1. Missing DeviceOrientationEvent -> graceful no-tilt fallback
          delete winAny.DeviceOrientationEvent;
          const H = await loadHeadCtlFresh();
          const { viewer, btn } = makeViewer(document);
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.equal(H.state().on, false);

          // 2. Denied requestPermission rejection -> graceful tiltDenied fallback
          winAny.DeviceOrientationEvent = {
            requestPermission: async () => {
              throw new Error('not from tap');
            },
          };
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.equal(H.state().on, false);

          // 3. Valid tilt wait stopped early -> listener removed & no rejection
          winAny.DeviceOrientationEvent = {
            requestPermission: async () => 'granted',
          };
          H.toggle(viewer, btn);
          await flushMicrotasks();
          assert.equal(added.size, 1, 'deviceorientation listener should be registered while waiting');
          H.stop();
          await flushMicrotasks();
          assert.equal(added.size, 0, 'deviceorientation listener must be removed on stop()');
          assert.equal(unhandled.length, 0);
          delete winAny.DeviceOrientationEvent;
        } finally {
          process.off('unhandledRejection', onUnhandled);
          installGlobal('addEventListener', origAdd);
          installGlobal('removeEventListener', origRemove);
          restoreNav();
          restoreMatchMedia();
        }
      });
    });
  });
});
