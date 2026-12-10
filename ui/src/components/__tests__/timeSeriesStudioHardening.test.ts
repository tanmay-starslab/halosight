import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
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

  describe('R31: TimeSeriesStudioModal happy-dom GIF/PNG/WebM exports, FPS/subframes, and close()/destroy() cancellation', () => {
    const makeEpoch = (idx: number) => ({
      epoch_idx: idx,
      snap_num: 10 + idx,
      redshift: 2 - idx,
      scale_factor: 1 / (3 - idx),
      lookback_gyr: 10 - idx * 2,
      label: `z=${2 - idx}`,
      applied_center_kpc: [0, 0, 0],
      num_cells: 64,
    });
    const makeMetrics = (idx: number) => ({
      epoch_idx: idx,
      snap_num: 10 + idx,
      redshift: 2 - idx,
      lookback_gyr: 10 - idx * 2,
      log_mstar: 10.5,
      sfr_msun_yr: 4.2,
      central_ne_cm3: 0.05,
      t_sl_kev: 0.8,
      k0_kev_cm2: 12,
      log_n_ovi: 14.3,
      log_n_hi: 19.1,
      frb_dm_pc_cm3: 110,
      compton_y: 1e-6,
    });
    const makeManifest = () => ({
      sequence: {
        sequence_id: 'seq-r31',
        title: 'Test Evolution',
        source_kind: 'demo',
        grid_size: 4,
        half_extent_kpc: 100,
        scale_bar_kpc: 50,
        recenter_mpb: true,
        epochs: [makeEpoch(0), makeEpoch(1)],
        metric_track: { epochs: [makeMetrics(0), makeMetrics(1)] },
      },
      active_field: 'nh',
      active_field_label: 'n_H',
      active_field_units: 'cm^-3',
      active_view: 'face',
      locked_joint_bounds: [-6, 0],
      cached_frames: 2,
      max_cached_frames: 16,
      cache_hits: 1,
      cache_misses: 0,
      cache_evictions: 0,
      elapsed_ms: 1,
    });
    const makeFrame = (t: number) => ({
      sequence_id: 'seq-r31',
      t_float: t,
      epoch_low: 0,
      epoch_high: 1,
      alpha: t,
      snap_num_interp: 10 + t,
      redshift: 2 - t,
      lookback_gyr: 10 - t * 2,
      field: 'nh',
      field_label: 'n_H',
      field_units: 'cm^-3',
      view: 'face',
      size: 4,
      half_extent_kpc: 100,
      scale_bar_kpc: 50,
      locked_joint_bounds: [-6, 0],
      values: new Array(16).fill(-3 + t),
      metrics: makeMetrics(0),
      cached_frames: 2,
      max_cached_frames: 16,
      cache_hits: 1,
      cache_misses: 0,
      cache_evictions: 0,
      elapsed_ms: 1,
    });

    it('emits 4x subframes (0.25 step) and exports GIF89a + PNG ZIP at 30 fps while releasing scratch canvases', async () => {
      await withDom(async ({ document: doc }) => {
        const prevFetch = globalThis.fetch;
        const prevCreateObjectUrl = URL.createObjectURL;
        const prevRevokeObjectUrl = URL.revokeObjectURL;
        const createdCanvases: HTMLCanvasElement[] = [];
        const origCreateElement = doc.createElement.bind(doc);
        doc.createElement = ((tag: string) => {
          const el = origCreateElement(tag);
          if (tag.toLowerCase() === 'canvas') {
            const cv = el as unknown as HTMLCanvasElement;
            (cv as unknown as { toBlob: (cb: (b: Blob | null) => void) => void }).toBlob = (cb) =>
              cb(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], { type: 'image/png' }));
            createdCanvases.push(cv);
          }
          return el;
        }) as typeof doc.createElement;

        const downloads: Array<{ blob: Blob }> = [];
        URL.createObjectURL = ((blob: Blob) => {
          downloads.push({ blob });
          return `blob:test-${downloads.length}`;
        }) as typeof URL.createObjectURL;
        URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

        const requestedTimes: number[] = [];
        globalThis.fetch = (async (url: string, init?: { body?: string }) => {
          if (String(url).includes('/api/timeseries/open')) {
            return new Response(JSON.stringify(makeManifest()), { status: 200 });
          }
          if (String(url).includes('/api/timeseries/frame')) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { t_float: number };
            requestedTimes.push(parsed.t_float);
            return new Response(JSON.stringify(makeFrame(parsed.t_float)), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }) as typeof fetch;

        const notifications: Array<{ msg: string; sub?: string }> = [];
        const modal = new TimeSeriesStudioModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        doc.body.appendChild(modal.el);
        try {
          modal.open();
          await new Promise((r) => setTimeout(r, 25));

          // Switch FPS to 30
          const fpsSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="fps-select"]')!;
          fpsSel.value = '30';
          fpsSel.dispatchEvent(new Event('change'));

          // 1. Animated GIF export at 30 fps with 4x subframes (0, 0.25, 0.5, 0.75, 1.0)
          requestedTimes.length = 0;
          const gifBytes = await modal.exportAnimatedGif();
          assert.ok(gifBytes && gifBytes.length > 800);
          assert.deepEqual(requestedTimes, [0, 0.25, 0.5, 0.75, 1]);
          // First GCE is immediately after 13-byte header + 768-byte GCT + 19-byte NETSCAPE2.0
          const gceOff = 13 + 768 + 19;
          const delayCs = gifBytes[gceOff + 4] | (gifBytes[gceOff + 5] << 8);
          assert.ok(delayCs <= 4, `30 fps GIF delayCs must not be capped to <=15 fps (got ${delayCs})`);

          // 2. PNG ZIP bundle export
          await modal.exportPngFrames();
          assert.equal(downloads.length, 2);
          const zipBytes = new Uint8Array(await downloads[1].blob.arrayBuffer());
          const zdv = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);
          assert.equal(zdv.getUint32(0, true), 0x04034b50);
          assert.equal(zdv.getUint16(6, true) & 0x0800, 0x0800);
          assert.ok(notifications.some((n) => n.msg === 'Exported PNG Frame Bundle'));

          // All scratch canvases created during exports must be cleared to 0x0
          const scratchCanvases = createdCanvases.slice(1); // skip constructor offscreenCanvas
          assert.ok(scratchCanvases.length >= 2);
          for (const sc of scratchCanvases) {
            assert.equal(sc.width, 0);
            assert.equal(sc.height, 0);
          }

          // Toggle 4x subframes off -> 1.0 step
          modal.el.querySelector<HTMLButtonElement>('[data-action="toggle-smooth"]')!.click();
          requestedTimes.length = 0;
          await modal.exportAnimatedGif();
          assert.deepEqual(requestedTimes, [0, 1]);

          modal.destroy();
          const offscreen = (modal as unknown as { offscreenCanvas: HTMLCanvasElement | null; offscreenImageData: ImageData | null });
          assert.equal(offscreen.offscreenCanvas, null);
          assert.equal(offscreen.offscreenImageData, null);
        } finally {
          globalThis.fetch = prevFetch;
          URL.createObjectURL = prevCreateObjectUrl;
          URL.revokeObjectURL = prevRevokeObjectUrl;
        }
      });
    });

    it('honors fps=30 in exportWebM and aborts active post-fetch WebM timer loop on close()/destroy() without downloading', async () => {
      await withDom(async ({ window: win, document: doc }) => {
        const prevFetch = globalThis.fetch;
        const prevCreateObjectUrl = URL.createObjectURL;
        const prevRevokeObjectUrl = URL.revokeObjectURL;
        const prevMediaRecorder = (globalThis as Record<string, unknown>).MediaRecorder;

        let captureFps = 0;
        let stoppedTracks = 0;
        let recorderStops = 0;
        const downloadCalls: Blob[] = [];
        const timeoutDelays: number[] = [];

        class HappyMediaRecorder {
          static isTypeSupported = () => true;
          state: 'inactive' | 'recording' = 'inactive';
          ondataavailable: ((ev: { data: { size: number; arrayBuffer?: () => Promise<ArrayBuffer> } }) => void) | null = null;
          onstop: (() => void) | null = null;
          onerror: ((ev: { error?: Error }) => void) | null = null;
          start(): void {
            this.state = 'recording';
          }
          stop(): void {
            recorderStops += 1;
            if (this.state === 'inactive') return;
            this.state = 'inactive';
            this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }) });
            this.onstop?.();
          }
        }

        const fakeStream = {
          getTracks: () => [{ stop: () => { stoppedTracks += 1; } }],
        };
        const CanvasProto = (win.HTMLCanvasElement as unknown as { prototype: Record<string, unknown> }).prototype;
        const origSetTimeout = win.setTimeout.bind(win);
        (win as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((
          fn: (...args: unknown[]) => void,
          ms?: number,
          ...args: unknown[]
        ) => {
          if (typeof ms === 'number' && ms > 0) timeoutDelays.push(ms);
          return origSetTimeout(fn, ms, ...args);
        }) as typeof setTimeout;
        CanvasProto.captureStream = (fps: number) => {
          captureFps = fps;
          return fakeStream;
        };
        (globalThis as Record<string, unknown>).MediaRecorder = HappyMediaRecorder;
        URL.createObjectURL = ((blob: Blob) => {
          downloadCalls.push(blob);
          return 'blob:webm-test';
        }) as typeof URL.createObjectURL;
        URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;

        globalThis.fetch = (async (url: string, init?: { body?: string }) => {
          if (String(url).includes('/api/timeseries/open')) {
            return new Response(JSON.stringify(makeManifest()), { status: 200 });
          }
          if (String(url).includes('/api/timeseries/frame')) {
            const parsed = JSON.parse(String(init?.body ?? '{}')) as { t_float: number };
            return new Response(JSON.stringify(makeFrame(parsed.t_float)), { status: 200 });
          }
          return new Response('{}', { status: 404 });
        }) as typeof fetch;

        const notifications: Array<{ msg: string; sub?: string }> = [];
        const modal = new TimeSeriesStudioModal({
          onNotify: (msg, sub) => notifications.push({ msg, sub }),
        });
        doc.body.appendChild(modal.el);
        try {
          modal.open();
          await new Promise((r) => setTimeout(r, 25));

          const fpsSel = modal.el.querySelector<HTMLSelectElement>('[data-slot="fps-select"]')!;
          fpsSel.value = '30';
          fpsSel.dispatchEvent(new Event('change'));

          // Happy-path WebM at 30 fps
          timeoutDelays.length = 0;
          await modal.exportWebM();
          assert.equal(captureFps, 30);
          assert.ok(
            timeoutDelays.some((d) => d === 33),
            `30 fps WebM must pace frames at ~33ms instead of 40ms cap (saw ${timeoutDelays.join(',')})`,
          );
          assert.equal(downloadCalls.length, 1);
          assert.ok(notifications.some((n) => n.msg === 'Exported WebM Movie'));

          // Now start another WebM export and call close() mid-recording loop
          downloadCalls.length = 0;
          notifications.length = 0;
          stoppedTracks = 0;
          recorderStops = 0;
          const exportPromise = modal.exportWebM();
          await new Promise((r) => setTimeout(r, 15));
          modal.close({ silent: true });
          await exportPromise;

          assert.equal(downloadCalls.length, 0, 'close() must abort exportWebM without triggering downloadBlob');
          assert.equal(notifications.length, 0, 'close() abort must not emit completion/failure notifications');
          assert.ok(stoppedTracks >= 1, 'close() abort must stop MediaStream tracks');
          assert.ok(recorderStops >= 1, 'close() abort must stop MediaRecorder');
        } finally {
          globalThis.fetch = prevFetch;
          URL.createObjectURL = prevCreateObjectUrl;
          URL.revokeObjectURL = prevRevokeObjectUrl;
          if (prevMediaRecorder === undefined) delete (globalThis as Record<string, unknown>).MediaRecorder;
          else (globalThis as Record<string, unknown>).MediaRecorder = prevMediaRecorder;
        }
      });
    });
  });
});
