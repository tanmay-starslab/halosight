import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CAMERA_FLY_TO_DURATION_MS,
  CameraHistory,
  DEFAULT_CAMERA_HISTORY_LIMIT,
  DEFAULT_INTERACTIVE_DPR_CAP,
  DEFAULT_INTERACTIVE_DPR_SETTLE_MS,
  InteractiveDprController,
  cameraSnapshotEquals,
  computeInteractiveDprDirective,
  cubicEaseOut,
  interpolateCameraSnapshot,
  resolveCameraHistoryShortcut,
  type CameraSnapshot,
} from '../lib/cameraHistory';
import { withDom } from '../test/domHarness';
import { Viewport3D } from '../components/Viewport3D';

function makeSnap(
  pos: [number, number, number],
  overrides: Partial<CameraSnapshot> = {},
): CameraSnapshot {
  return {
    position: pos,
    target: [0, 0, 0],
    up: [0, 1, 0],
    fov: 22,
    projection: 'persp',
    ...overrides,
  };
}

describe('CameraHistory (Wave 165A)', () => {
  it('records snapshots, deduplicates sub-epsilon jitter, and supports undo/redo', () => {
    const history = new CameraHistory();
    assert.equal(history.getMaxEntries(), DEFAULT_CAMERA_HISTORY_LIMIT);
    assert.equal(history.canUndo(), false);
    assert.equal(history.canRedo(), false);
    assert.equal(history.undo(), null);
    assert.equal(history.redo(), null);

    const p1 = makeSnap([0, 0, 100], { preset: 'face-on' });
    const p1Jitter = makeSnap([0.0001, -0.0001, 100.0002], { preset: 'face-on' });
    const p2 = makeSnap([100, 0, 0], { preset: 'edge-on' });
    const p3 = makeSnap([60, 60, 60], { preset: 'iso' });

    assert.equal(history.record(p1), true);
    assert.equal(history.size(), 1);
    assert.equal(history.canUndo(), false);

    // Sub-epsilon jitter should be deduplicated
    assert.equal(history.record(p1Jitter), false);
    assert.equal(history.size(), 1);

    assert.equal(history.record(p2), true);
    assert.equal(history.record(p3), true);
    assert.equal(history.size(), 3);
    assert.equal(history.canUndo(), true);
    assert.equal(history.canRedo(), false);

    // Undo back to p2
    const u1 = history.undo();
    assert.ok(u1);
    assert.deepEqual(u1.position, p2.position);
    assert.equal(u1.preset, 'edge-on');
    assert.equal(history.canUndo(), true);
    assert.equal(history.canRedo(), true);

    // Mutating returned clone must not corrupt internal history
    u1.position[0] = 99999;
    assert.deepEqual(history.current()?.position, p2.position);

    // Undo back to p1
    const u2 = history.undo();
    assert.ok(u2);
    assert.deepEqual(u2.position, p1.position);
    assert.equal(history.canUndo(), false);
    assert.equal(history.canRedo(), true);

    // Redo forward to p2
    const r1 = history.redo();
    assert.ok(r1);
    assert.deepEqual(r1.position, p2.position);

    // Recording a new move truncates the forward redo branch (p3)
    const p4 = makeSnap([0, 120, 0]);
    assert.equal(history.record(p4), true);
    assert.equal(history.size(), 3);
    assert.equal(history.canRedo(), false);
    assert.deepEqual(history.current()?.position, p4.position);
  });

  it('enforces bounded 50-entry capacity by evicting oldest snapshots', () => {
    const history = new CameraHistory(50);
    for (let i = 0; i < 65; i += 1) {
      assert.equal(history.record(makeSnap([i * 10 + 10, 0, 50])), true);
    }
    assert.equal(history.size(), 50);
    assert.equal(history.index(), 49);
    const entries = history.entries();
    assert.equal(entries.length, 50);
    // Oldest retained should be i = 15 (position x = 160)
    assert.equal(entries[0].position[0], 160);
    assert.equal(entries[49].position[0], 650);
  });

  it('rejects degenerate or non-finite snapshots and supports clear()', () => {
    const history = new CameraHistory();
    assert.equal(history.record(makeSnap([0, 0, 0])), false); // position == target
    assert.equal(history.record(makeSnap([NaN, 0, 100])), false);
    assert.equal(history.record(makeSnap([0, 0, 100], { up: [0, 0, 0] })), false);
    assert.equal(history.size(), 0);

    assert.equal(history.record(makeSnap([0, 0, 100])), true);
    assert.equal(history.record(makeSnap([0, 100, 0])), true);
    history.clear();
    assert.equal(history.size(), 0);
    assert.equal(history.canUndo(), false);
    assert.equal(history.canRedo(), false);
  });

  it('cameraSnapshotEquals distinguishes projection, fov, and orthoZoom changes', () => {
    const base = makeSnap([0, 0, 100], { fov: 22, projection: 'persp' });
    assert.equal(cameraSnapshotEquals(base, makeSnap([0, 0, 100], { fov: 22.001 })), true);
    assert.equal(cameraSnapshotEquals(base, makeSnap([0, 0, 100], { fov: 35 })), false);
    assert.equal(cameraSnapshotEquals(base, makeSnap([0, 0, 100], { projection: 'ortho' })), false);
    assert.equal(
      cameraSnapshotEquals(
        makeSnap([0, 0, 100], { projection: 'ortho', orthoZoom: 1.5 }),
        makeSnap([0, 0, 100], { projection: 'ortho', orthoZoom: 2.0 }),
      ),
      false,
    );
    // Non-finite or negative epsilons must fall back safely rather than breaking deduplication
    assert.equal(cameraSnapshotEquals(base, makeSnap([100, 0, 0]), { position: Number.NaN }), false);
    assert.equal(cameraSnapshotEquals(base, makeSnap([100, 0, 0]), { position: Number.POSITIVE_INFINITY }), false);
    assert.equal(cameraSnapshotEquals(base, base, { position: -1 }), true);
    // Corrupt snapshots never compare equal
    assert.equal(cameraSnapshotEquals(base, makeSnap([Number.NaN, 0, 100])), false);
    assert.equal(
      cameraSnapshotEquals(
        base,
        makeSnap([0, 0, 100], { projection: 'ortho', orthoZoom: Number.NaN }),
      ),
      false,
    );
  });

  it('rejects overflowed vectors, corrupt ortho metadata, and respects boundary/options hardening', () => {
    const opts = { maxEntries: 1, epsilon: { position: 0.01 } };
    const history = new CameraHistory(opts);
    // maxEntries is clamped to at least 2
    assert.equal(history.getMaxEntries(), 2);
    // Mutating caller epsilon after construction must not affect history behavior
    opts.epsilon.position = 1e6;

    const p1 = makeSnap([10, 0, 100]);
    const p2 = makeSnap([11, 0, 100]);
    const p3 = makeSnap([12, 0, 100]);
    assert.equal(history.record(p1), true);
    // Corrupt entries must be rejected without touching existing entries or redo branch
    assert.equal(history.record(makeSnap([1e308, 0, 0], { target: [-1e308, 0, 0] })), false);
    assert.equal(history.record(makeSnap([0, 0, 100], { projection: 'ortho', orthoZoom: Number.NaN })), false);
    assert.equal(history.record(makeSnap([0, 0, 100], { projection: 'ortho', orthoTop: -5 })), false);
    assert.equal(history.record(makeSnap([0, 0, 100], { preset: 42 as unknown as string })), false);
    assert.equal(history.size(), 1);

    // Non-mutated epsilon still records 1-unit move
    assert.equal(history.record(p2), true);
    // Exact duplicate entry ignored
    assert.equal(history.record(p2), false);
    // Capacity 2 evicts oldest entry cleanly
    assert.equal(history.record(p3), true);
    assert.equal(history.size(), 2);
    assert.deepEqual(history.undo()?.position, p2.position);
    assert.equal(history.undo(), null);
    assert.equal(history.index(), 0);
    assert.deepEqual(history.redo()?.position, p3.position);
    assert.equal(history.redo(), null);
    assert.equal(history.index(), 1);

    const nonFiniteMax = new CameraHistory({ maxEntries: Number.NaN });
    assert.equal(nonFiniteMax.getMaxEntries(), DEFAULT_CAMERA_HISTORY_LIMIT);
  });
});

describe('Smooth Fly-To Interpolation & Shortcuts (Wave 165A)', () => {
  it('cubicEaseOut is monotonic, clamped, and satisfies 1 - (1 - t)^3', () => {
    assert.equal(cubicEaseOut(-0.5), 0);
    assert.equal(cubicEaseOut(0), 0);
    assert.equal(cubicEaseOut(Number.NaN), 0);
    assert.equal(cubicEaseOut(Number.NEGATIVE_INFINITY), 0);
    assert.ok(Math.abs(cubicEaseOut(0.5) - 0.875) < 1e-12);
    assert.equal(cubicEaseOut(1), 1);
    assert.equal(cubicEaseOut(2), 1);
    assert.equal(cubicEaseOut(Number.POSITIVE_INFINITY), 1);
  });

  it('interpolateCameraSnapshot preserves spherical orbit radius and handles antipodal views', () => {
    const from = makeSnap([0, 0, 100], { up: [0, 1, 0], fov: 20, preset: 'face-on' });
    const to = makeSnap([100, 0, 0], { up: [0, 1, 0], fov: 30, preset: 'edge-on' });

    assert.deepEqual(interpolateCameraSnapshot(from, to, 0).position, from.position);
    assert.deepEqual(interpolateCameraSnapshot(from, to, Number.NaN), from);
    assert.deepEqual(interpolateCameraSnapshot(from, to, 1).position, to.position);
    assert.deepEqual(interpolateCameraSnapshot(from, to, Number.POSITIVE_INFINITY).position, to.position);

    const mid = interpolateCameraSnapshot(from, to, 0.5);
    const midRadius = Math.hypot(...mid.position);
    assert.ok(
      Math.abs(midRadius - 100) < 1e-6,
      `Expected spherical arc radius 100, got ${midRadius}`,
    );
    assert.ok(mid.position[0] > 0 && mid.position[2] > 0);
    assert.ok(Math.abs(mid.fov - (20 + (30 - 20) * 0.875)) < 1e-6);

    // Antipodal 180-degree transition must remain finite and on the sphere
    const opposite = makeSnap([0, 0, -100], { up: [0, 1, 0], fov: 20 });
    const antiMid = interpolateCameraSnapshot(from, opposite, 0.5);
    assert.ok(antiMid.position.every((n) => Number.isFinite(n)));
    assert.ok(Math.abs(Math.hypot(...antiMid.position) - 100) < 1e-5);
  });

  it('resolveCameraHistoryShortcut maps Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z / Ctrl+Y only', () => {
    assert.equal(resolveCameraHistoryShortcut({ key: 'z', ctrlKey: true }), 'undo');
    assert.equal(resolveCameraHistoryShortcut({ key: 'Z', metaKey: true }), 'undo');
    assert.equal(resolveCameraHistoryShortcut({ key: 'z', ctrlKey: true, shiftKey: true }), 'redo');
    assert.equal(resolveCameraHistoryShortcut({ key: 'Z', metaKey: true, shiftKey: true }), 'redo');
    assert.equal(resolveCameraHistoryShortcut({ key: 'y', ctrlKey: true }), 'redo');
    // Non-matching or unsafe combinations
    assert.equal(resolveCameraHistoryShortcut({ key: 'z' }), null);
    assert.equal(resolveCameraHistoryShortcut({ key: 'z', ctrlKey: true, altKey: true }), null);
    assert.equal(resolveCameraHistoryShortcut({ key: 'y', metaKey: true }), null);
    assert.equal(resolveCameraHistoryShortcut({ key: 'a', ctrlKey: true }), null);
  });
});

describe('Interactive Adaptive DPR Controller (Wave 165A)', () => {
  it('computeInteractiveDprDirective caps DPR during drag without mutating other fields', () => {
    const base = {
      deviceTier: 'webgl2-desktop',
      dprScale: 2.0,
      interactiveDprScale: 1.5,
      raymarchSteps: 96,
    };
    const scaled = computeInteractiveDprDirective(base, DEFAULT_INTERACTIVE_DPR_CAP);
    assert.equal(scaled.dprScale, 1.0);
    assert.equal(scaled.interactiveDprScale, 1.0);
    assert.equal(scaled.raymarchSteps, 96);
    // Original object untouched
    assert.equal(base.dprScale, 2.0);

    // If base DPR is already below cap, never upscale it
    const lowBase = { dprScale: 0.75, interactiveDprScale: 0.6 };
    const lowScaled = computeInteractiveDprDirective(lowBase, 1.0);
    assert.equal(lowScaled.dprScale, 0.75);
    assert.equal(lowScaled.interactiveDprScale, 0.6);

    // Non-finite DPR or cap must never propagate NaN
    const infCap = computeInteractiveDprDirective(base, Number.POSITIVE_INFINITY);
    assert.equal(infCap.dprScale, 2.0);
    const nanBase = computeInteractiveDprDirective({ dprScale: Number.NaN, interactiveDprScale: Number.NaN }, 1.25);
    assert.equal(nanBase.dprScale, 1.25);
    assert.equal(nanBase.interactiveDprScale, 1.25);
  });

  it('InteractiveDprController activates on drag/wheel, sanitizes settleMs, and cleans up timers on dispose', () => {
    const transitions: boolean[] = [];
    const timers = new Map<number, { fn: () => void; ms: number }>();
    let nextId = 1;

    const ctl = new InteractiveDprController({
      settleMs: Number.NaN,
      onActiveChange: (active) => transitions.push(active),
      scheduleTimer: (fn, ms) => {
        const id = nextId++;
        timers.set(id, { fn, ms });
        return id;
      },
      cancelTimer: (id) => {
        timers.delete(id);
      },
    });

    ctl.beginDrag();
    assert.equal(ctl.isActive(), true);
    assert.deepEqual(transitions, [true]);

    ctl.endDrag();
    assert.equal(ctl.isActive(), true);
    assert.equal(timers.size, 1);
    const [pending] = [...timers.values()];
    assert.equal(pending.ms, DEFAULT_INTERACTIVE_DPR_SETTLE_MS);

    // Starting another drag cancels restore and stays active without duplicate callback
    ctl.beginDrag();
    assert.equal(timers.size, 0);
    assert.deepEqual(transitions, [true]);

    ctl.endDrag();
    const [[restoreId, restoreEntry]] = [...timers.entries()];
    timers.delete(restoreId);
    restoreEntry.fn();
    assert.equal(ctl.isActive(), false);
    assert.deepEqual(transitions, [true, false]);

    // Wheel bursts debounce restore cleanly
    ctl.pulseWheel();
    ctl.pulseWheel();
    assert.equal(ctl.isActive(), true);
    assert.equal(timers.size, 1);
    assert.deepEqual(transitions, [true, false, true]);

    ctl.dispose();
    assert.equal(timers.size, 0);
    assert.equal(ctl.isActive(), false);
    // Post-dispose calls must not schedule timers or emit transitions
    ctl.beginDrag();
    ctl.endDrag();
    ctl.pulseWheel();
    assert.equal(timers.size, 0);
    assert.equal(ctl.isActive(), false);
    assert.deepEqual(transitions, [true, false, true]);
  });
});

describe('Viewport3D Pro-Studio Toolbar, Undo/Redo, Fly-To, Cursor & Interactive DPR (happy-dom)', () => {
  it('mounts Undo/Redo buttons without duplicating presets, handles keyboard undo/redo, preserves cursors, and scales DPR', async () => {
    await withDom(async ({ window, document }) => {
      // Force prefers-reduced-motion: reduce for deterministic instant assertion first
      let reducedMotion = true;
      (window as unknown as { matchMedia?: unknown }).matchMedia = (query: string) => ({
        matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      });

      const vp = new Viewport3D({ deferInitialMount: true });
      document.body.appendChild(vp.el);

      // 1. Existing canonical presets intact & not duplicated + Undo/Redo present
      const presets = Array.from(vp.el.querySelectorAll<HTMLButtonElement>('[data-camera-preset]')).map(
        (b) => b.dataset.cameraPreset,
      );
      assert.deepEqual(presets, ['face-on', 'edge-on', 'iso', 'reset']);

      const undoBtn = vp.el.querySelector<HTMLButtonElement>('[data-camera-history="undo"]');
      const redoBtn = vp.el.querySelector<HTMLButtonElement>('[data-camera-history="redo"]');
      assert.ok(undoBtn && redoBtn, 'Expected Undo and Redo buttons in 3D toolbar');
      assert.equal(undoBtn.textContent, '↩');
      assert.equal(redoBtn.textContent, '↪');
      assert.equal(undoBtn.disabled, true);
      assert.equal(redoBtn.disabled, true);

      // 2. Semantic cursor preservation (#2178) during drag + interactive DPR
      assert.equal(vp.el.dataset.cursor, 'grab');
      vp.el.dispatchEvent(
        new window.PointerEvent('pointerdown', { bubbles: true }) as unknown as Event,
      );
      assert.equal(vp.el.dataset.cursor, 'grabbing');
      assert.equal(document.documentElement.dataset.cursorLock, 'grabbing');
      assert.equal(vp.isInteractiveDprActive(), true);
      assert.equal(vp.el.dataset.interactiveDpr, 'scaled');

      window.dispatchEvent(new window.PointerEvent('pointerup', { bubbles: true }));
      assert.equal(vp.el.dataset.cursor, 'grab');
      assert.equal(document.documentElement.dataset.cursorLock, undefined);

      // Wait for ~120ms settle to restore full HiDPI DPR
      await new Promise((r) => setTimeout(r, 170));
      assert.equal(vp.isInteractiveDprActive(), false);
      assert.equal(vp.el.dataset.interactiveDpr, undefined);

      // 3. Mock iframe ready + capture posted messages
      const posted: Array<Record<string, unknown>> = [];
      const fakeWin = {
        postMessage: (msg: Record<string, unknown>) => {
          posted.push(msg);
        },
      };
      const internals = vp as unknown as {
        iframe: {
          contentWindow: typeof fakeWin;
          getAttribute: (k: string) => string | null;
          src: string;
          remove: () => void;
        };
        iframeReady: boolean;
        handleMessage: (ev: MessageEvent) => void;
        isTrustedIframeMessage: () => boolean;
      };
      internals.iframe = {
        contentWindow: fakeWin,
        getAttribute: () => '/portals/unified3d/index.html',
        src: 'http://localhost/portals/unified3d/index.html',
        remove: () => {},
      };
      internals.iframeReady = true;
      internals.isTrustedIframeMessage = () => true;

      const emitPose = (pos: [number, number, number]) => {
        internals.handleMessage({
          source: fakeWin,
          origin: 'http://localhost',
          data: {
            type: 'cgs:camera-pose-changed',
            pose: makeSnap(pos),
          },
        } as unknown as MessageEvent);
      };

      emitPose([0, 0, 120]);
      emitPose([120, 0, 0]);
      assert.equal(vp.getCameraHistoryLength(), 2);
      assert.equal(vp.canUndoCamera(), true);
      assert.equal(undoBtn.disabled, false);

      // Ctrl+Z inside a text input MUST NOT hijack undo
      const input = document.createElement('input');
      vp.el.appendChild(input);
      input.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }) as unknown as Event,
      );
      assert.equal(vp.canRedoCamera(), false, 'Input focus must not trigger 3D camera undo');
      input.remove();

      // Ctrl+Z on viewport triggers undo (instant under prefers-reduced-motion: reduce)
      posted.length = 0;
      vp.el.dispatchEvent(
        new window.KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true }) as unknown as Event,
      );
      assert.equal(vp.canRedoCamera(), true);
      assert.equal(redoBtn.disabled, false);
      const undoCamMsg = posted.find((m) => m.type === 'cgs:camera');
      assert.ok(undoCamMsg, 'Expected cgs:camera message on undo');
      assert.deepEqual(undoCamMsg.position, [0, 0, 120]);

      // Multi-echo suppression: multiple cgs:camera-pose-changed echoes from setProjectionMode / setFov / final pose
      // must NOT truncate the redo stack or add spurious history entries
      emitPose([120, 0, 0]);
      emitPose([120, 0, 0]);
      emitPose([0, 0, 120]);
      assert.equal(vp.getCameraHistoryLength(), 2, 'Undo echoes must not inflate history');
      assert.equal(vp.canRedoCamera(), true, 'Undo echoes must not truncate redo branch');

      // Forwarded iframe cgs:keydown (Ctrl+Shift+Z) routes to redoCamera and stops propagation
      posted.length = 0;
      let stoppedPropagation = false;
      internals.handleMessage({
        source: fakeWin,
        origin: 'http://localhost',
        stopImmediatePropagation: () => {
          stoppedPropagation = true;
        },
        data: {
          type: 'cgs:keydown',
          key: 'z',
          ctrlKey: true,
          shiftKey: true,
        },
      } as unknown as MessageEvent);
      assert.equal(stoppedPropagation, true, 'Expected iframe cgs:keydown redo to stop propagation');
      const redoCamMsg = posted.find((m) => m.type === 'cgs:camera');
      assert.ok(redoCamMsg, 'Expected cgs:camera message on iframe cgs:keydown redo');
      assert.deepEqual(redoCamMsg.position, [120, 0, 0]);

      // Preset button sends durationMs=0 under reduced motion, 280ms otherwise
      posted.length = 0;
      vp.setCameraPreset('iso');
      const presetReduced = posted.find((m) => m.type === 'cgs:camera-preset');
      assert.equal(presetReduced?.durationMs, 0);

      reducedMotion = false;
      posted.length = 0;
      vp.setCameraPreset('face-on');
      const presetSmooth = posted.find((m) => m.type === 'cgs:camera-preset');
      assert.equal(presetSmooth?.durationMs, CAMERA_FLY_TO_DURATION_MS);

      // Interactive DPR boost posts cgs:set-adaptive-quality with dprScale <= 1.0
      posted.length = 0;
      vp.beginInteractiveDprBoost();
      const scaledMsg = posted.find((m) => m.type === 'cgs:set-adaptive-quality');
      assert.ok(scaledMsg, 'Expected adaptive quality post on interactive DPR boost');
      assert.ok(Number(scaledMsg.dprScale) <= 1.0);

      // Smooth RAF fly-to animates intermediate frames and cancels immediately on wheel/pointerdown
      const rafCallbacks: Array<(ts: number) => void> = [];
      let rafId = 1;
      const cancelledRafs: number[] = [];
      const origRaf = globalThis.requestAnimationFrame;
      const origCaf = globalThis.cancelAnimationFrame;
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
        rafCallbacks.push(cb);
        return rafId++;
      }) as typeof requestAnimationFrame;
      globalThis.cancelAnimationFrame = ((id: number) => {
        cancelledRafs.push(id);
      }) as typeof cancelAnimationFrame;

      try {
        posted.length = 0;
        vp.flyToCameraPose(makeSnap([0, 120, 0]), { durationMs: 280, recordHistory: false });
        assert.equal(rafCallbacks.length, 1, 'Expected smooth fly-to to schedule requestAnimationFrame');
        // User wheel cancels fly-to immediately
        vp.el.dispatchEvent(new window.WheelEvent('wheel', { deltaY: -40, bubbles: true }) as unknown as Event);
        assert.equal(cancelledRafs.length, 1, 'Expected wheel input to cancel active fly-to RAF');
      } finally {
        globalThis.requestAnimationFrame = origRaf;
        globalThis.cancelAnimationFrame = origCaf;
      }

      vp.dispose();
    });
  });
});
