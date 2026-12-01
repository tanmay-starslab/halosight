import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { computeScaleBarLayout, TimeSeriesStudioModal } from '../TimeSeriesStudioModal';

const modalSource = readFileSync(
  resolve(process.cwd(), 'src', 'components', 'TimeSeriesStudioModal.ts'),
  'utf8',
);

describe('Batch 49E TimeSeriesStudioModal — Movie Export & Scale Bar Hardening', () => {
  describe('P2: computeScaleBarLayout guards against non-positive and non-finite inputs', () => {
    it('computes clamped barPx and label for valid positive finite inputs', () => {
      const res = computeScaleBarLayout(100, 50, 400);
      assert.ok(res !== null);
      // totalExtentKpc = 200, rawBarPx = (50 / 200) * 400 = 100
      assert.equal(res.barPx, 100);
      assert.equal(res.label, '50 kpc');

      // Clamps to minimum 28px
      const small = computeScaleBarLayout(500, 5, 400);
      assert.ok(small !== null);
      assert.equal(small.barPx, 28);
      assert.equal(small.label, '5 kpc');

      // Clamps to maximum 0.4 * plotSide
      const large = computeScaleBarLayout(50, 80, 400);
      assert.ok(large !== null);
      assert.equal(large.barPx, 160);
      assert.equal(large.label, '80 kpc');
    });

    it('returns null for zero, negative, NaN, or infinite half_extent_kpc / scale_bar_kpc / plotSide', () => {
      assert.equal(computeScaleBarLayout(0, 50, 400), null);
      assert.equal(computeScaleBarLayout(-100, 50, 400), null);
      assert.equal(computeScaleBarLayout(Number.NaN, 50, 400), null);
      assert.equal(computeScaleBarLayout(Number.POSITIVE_INFINITY, 50, 400), null);

      assert.equal(computeScaleBarLayout(100, 0, 400), null);
      assert.equal(computeScaleBarLayout(100, -25, 400), null);
      assert.equal(computeScaleBarLayout(100, Number.NaN, 400), null);
      assert.equal(computeScaleBarLayout(100, Number.POSITIVE_INFINITY, 400), null);

      assert.equal(computeScaleBarLayout(100, 50, 0), null);
      assert.equal(computeScaleBarLayout(100, 50, -10), null);
      assert.equal(computeScaleBarLayout(100, 50, Number.NaN), null);
    });
  });

  describe('P1: exportWebM error handling, track cleanup, and GIF leak removal', () => {
    it('rejects done on MediaRecorder error, stops all stream tracks, and clears exporting state', async () => {
      let stoppedTracks = 0;
      let recorderStopCalls = 0;
      const notifications: Array<{ msg: string; sub?: string }> = [];

      class FakeMediaRecorder {
        static isTypeSupported = () => true;
        state: 'inactive' | 'recording' = 'inactive';
        ondataavailable: ((ev: { data: { size: number } }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: ((ev: { error?: Error }) => void) | null = null;
        start(): void {
          this.state = 'recording';
          // Simulate an async MediaRecorder failure before stop()
          setTimeout(() => {
            this.state = 'inactive';
            this.onerror?.({ error: new Error('encoder failure') });
          }, 5);
        }
        stop(): void {
          recorderStopCalls += 1;
          if (this.state === 'inactive') {
            throw new Error('InvalidStateError: already inactive');
          }
          this.state = 'inactive';
          this.onstop?.();
        }
      }

      const fakeStream = {
        getTracks: () => [
          { stop: () => { stoppedTracks += 1; } },
          { stop: () => { stoppedTracks += 1; } },
        ],
      };

      const prevWindow = (globalThis as Record<string, unknown>).window;
      const prevDocument = (globalThis as Record<string, unknown>).document;
      const prevMediaRecorder = (globalThis as Record<string, unknown>).MediaRecorder;

      (globalThis as Record<string, unknown>).window = { setTimeout };
      (globalThis as Record<string, unknown>).document = {
        createElement: () => ({
          width: 0,
          height: 0,
          captureStream: () => fakeStream,
        }),
      };
      (globalThis as Record<string, unknown>).MediaRecorder = FakeMediaRecorder;

      try {
        const busyTransitions: boolean[] = [];
        const fakeModal = {
          exporting: false,
          manifest: { sequence: { epochs: [{}, {}] } },
          mainCanvas: { captureStream: () => fakeStream },
          fps: 25,
          preset: 'evolving_cgm_outflow',
          field: 'nh',
          view: 'edge',
          exportStatusEl: { textContent: '' },
          options: {
            onNotify: (msg: string, sub?: string) => notifications.push({ msg, sub }),
          },
          stopPlayback: () => {},
          setExportBusy(busy: boolean, statusText = '') {
            this.exporting = busy;
            this.exportStatusEl.textContent = statusText;
            busyTransitions.push(busy);
          },
          buildExportTimestamps: () => [0, 1],
          fetchAllExportFrames: async () => [{ id: 0 }, { id: 1 }],
          renderFrameToCanvas: () => {},
        };

        await TimeSeriesStudioModal.prototype.exportWebM.call(fakeModal);

        assert.equal(fakeModal.exporting, false, 'exporting must be reset to false after MediaRecorder error');
        assert.deepEqual(busyTransitions, [true, false]);
        assert.equal(stoppedTracks, 2, 'all MediaStream tracks must be stopped in finally');
        assert.equal(recorderStopCalls, 0, 'recorder.stop() must not be called when state is already inactive');
        assert.equal(notifications.length, 1);
        assert.equal(notifications[0].msg, 'WebM export failed');
        assert.match(notifications[0].sub ?? '', /encoder failure/);
      } finally {
        if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
        else (globalThis as Record<string, unknown>).window = prevWindow;
        if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
        else (globalThis as Record<string, unknown>).document = prevDocument;
        if (prevMediaRecorder === undefined) delete (globalThis as Record<string, unknown>).MediaRecorder;
        else (globalThis as Record<string, unknown>).MediaRecorder = prevMediaRecorder;
      }
    });

    it('stops active recorder and stream tracks in finally if frame rendering throws mid-export', async () => {
      let stoppedTracks = 0;
      let recorderStopCalls = 0;

      class FakeMediaRecorder {
        static isTypeSupported = () => true;
        state: 'inactive' | 'recording' = 'inactive';
        ondataavailable: ((ev: { data: { size: number } }) => void) | null = null;
        onstop: (() => void) | null = null;
        onerror: ((ev: { error?: Error }) => void) | null = null;
        start(): void {
          this.state = 'recording';
        }
        stop(): void {
          recorderStopCalls += 1;
          this.state = 'inactive';
          this.onstop?.();
        }
      }

      const fakeStream = {
        getTracks: () => [{ stop: () => { stoppedTracks += 1; } }],
      };

      const prevWindow = (globalThis as Record<string, unknown>).window;
      const prevDocument = (globalThis as Record<string, unknown>).document;
      const prevMediaRecorder = (globalThis as Record<string, unknown>).MediaRecorder;

      (globalThis as Record<string, unknown>).window = { setTimeout };
      (globalThis as Record<string, unknown>).document = {
        createElement: () => ({
          width: 0,
          height: 0,
          captureStream: () => fakeStream,
        }),
      };
      (globalThis as Record<string, unknown>).MediaRecorder = FakeMediaRecorder;

      try {
        const fakeModal = {
          exporting: false,
          manifest: { sequence: { epochs: [{}] } },
          mainCanvas: { captureStream: () => fakeStream },
          fps: 25,
          preset: 'evolving_cgm_outflow',
          field: 'nh',
          view: 'edge',
          exportStatusEl: { textContent: '' },
          options: { onNotify: () => {} },
          stopPlayback: () => {},
          setExportBusy(busy: boolean) {
            this.exporting = busy;
          },
          buildExportTimestamps: () => [0],
          fetchAllExportFrames: async () => [{ id: 0 }],
          renderFrameToCanvas: () => {
            throw new Error('canvas draw failed');
          },
        };

        await TimeSeriesStudioModal.prototype.exportWebM.call(fakeModal);

        assert.equal(fakeModal.exporting, false);
        assert.equal(recorderStopCalls, 1, 'finally must stop active recorder');
        assert.equal(stoppedTracks, 1, 'finally must stop all stream tracks');
      } finally {
        if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
        else (globalThis as Record<string, unknown>).window = prevWindow;
        if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
        else (globalThis as Record<string, unknown>).document = prevDocument;
        if (prevMediaRecorder === undefined) delete (globalThis as Record<string, unknown>).MediaRecorder;
        else (globalThis as Record<string, unknown>).MediaRecorder = prevMediaRecorder;
      }
    });

    it('does not retain GIF bytes on window.__cgsTimeSeriesLastGifBytes', () => {
      assert.ok(
        !modalSource.includes('__cgsTimeSeriesLastGifBytes'),
        'TimeSeriesStudioModal must not retain GIF Uint8Array on window.__cgsTimeSeriesLastGifBytes',
      );
    });
  });
});
