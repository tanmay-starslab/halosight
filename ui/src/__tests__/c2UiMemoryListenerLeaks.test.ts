import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { withDom } from '../test/domHarness';
import { FitsWorkspace } from '../components/FitsWorkspace';
import { LabsHubModal } from '../components/LabsHubModal';
import { LabView } from '../components/LabView';
import { SpectraPane } from '../components/SpectraPane';
import { Viewport3D } from '../components/Viewport3D';
import { labApi, type LabJobView, type LabManifest } from '../lib/labClient';

const UI_ROOT = process.cwd();

function readUi(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

interface TrackedRo {
  observed: unknown[];
  disconnected: number;
}

function installTrackingResizeObserver(): {
  instances: TrackedRo[];
  restore: () => void;
} {
  const orig = globalThis.ResizeObserver;
  const instances: TrackedRo[] = [];
  class TrackingResizeObserver {
    private rec: TrackedRo = { observed: [], disconnected: 0 };
    constructor() {
      instances.push(this.rec);
    }
    observe(target: unknown): void {
      this.rec.observed.push(target);
    }
    unobserve(): void {}
    disconnect(): void {
      this.rec.disconnected += 1;
    }
  }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = TrackingResizeObserver;
  return {
    instances,
    restore: () => {
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = orig;
    },
  };
}

function installManualRaf(): {
  flushAll: () => void;
  pendingCount: () => number;
  cancelledIds: number[];
  restore: () => void;
} {
  const origRaf = globalThis.requestAnimationFrame;
  const origCaf = globalThis.cancelAnimationFrame;
  const origWinRaf = typeof window !== 'undefined' ? window.requestAnimationFrame : undefined;
  const origWinCaf = typeof window !== 'undefined' ? window.cancelAnimationFrame : undefined;

  let nextId = 1;
  const queue = new Map<number, FrameRequestCallback>();
  const cancelledIds: number[] = [];

  const raf = (cb: FrameRequestCallback): number => {
    const id = nextId++;
    queue.set(id, cb);
    return id;
  };
  const caf = (id: number): void => {
    if (queue.delete(id)) {
      cancelledIds.push(id);
    }
  };

  (globalThis as unknown as { requestAnimationFrame: typeof requestAnimationFrame }).requestAnimationFrame = raf;
  (globalThis as unknown as { cancelAnimationFrame: typeof cancelAnimationFrame }).cancelAnimationFrame = caf;
  if (typeof window !== 'undefined') {
    (window as unknown as { requestAnimationFrame: typeof requestAnimationFrame }).requestAnimationFrame = raf;
    (window as unknown as { cancelAnimationFrame: typeof cancelAnimationFrame }).cancelAnimationFrame = caf;
  }

  return {
    flushAll: () => {
      const entries = [...queue.entries()];
      queue.clear();
      for (const [, cb] of entries) {
        cb(16);
      }
    },
    pendingCount: () => queue.size,
    cancelledIds,
    restore: () => {
      (globalThis as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = origRaf;
      (globalThis as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = origCaf;
      if (typeof window !== 'undefined') {
        (window as unknown as { requestAnimationFrame: unknown }).requestAnimationFrame = origWinRaf;
        (window as unknown as { cancelAnimationFrame: unknown }).cancelAnimationFrame = origWinCaf;
      }
    },
  };
}

describe('Cycle 2 UI memory, timer, RAF, ResizeObserver & objectURL leak fixes (#2012)', () => {
  it('1. Viewport3D.requestViewer cleans up window message listener and settles null on dispose()', async () => {
    await withDom(async ({ window, document }) => {
      const vp = new Viewport3D();
      document.body.appendChild(vp.el);
      const iframe = vp.el.querySelector('iframe') as HTMLIFrameElement;
      iframe.setAttribute('src', 'http://localhost:5173/portals/unified3d/index.html');
      const trustedWin = { postMessage: () => {} } as unknown as typeof window;
      Object.defineProperty(iframe, 'contentWindow', { value: trustedWin, configurable: true });

      const added: unknown[] = [];
      const removed: unknown[] = [];
      const origAdd = window.addEventListener.bind(window) as (type: string, fn: unknown, opts?: unknown) => void;
      const origRemove = window.removeEventListener.bind(window) as (type: string, fn: unknown, opts?: unknown) => void;
      (window as unknown as { addEventListener: (t: string, fn: unknown, o?: unknown) => void }).addEventListener = (
        type,
        fn,
        opts,
      ) => {
        if (type === 'message') added.push(fn);
        origAdd(type, fn, opts);
      };
      (window as unknown as { removeEventListener: (t: string, fn: unknown, o?: unknown) => void }).removeEventListener =
        (type, fn, opts) => {
          if (type === 'message') removed.push(fn);
          origRemove(type, fn, opts);
        };

      const pending = vp.requestViewer('cgs:camera-pose', {}, 5000);
      assert.equal(added.length, 1);
      vp.dispose();
      const res = await pending;
      assert.equal(res, null);
      assert.ok(removed.includes(added[0]), 'dispose() must remove requestViewer message listener');
    }, { url: 'http://localhost:5173/' });
  });

  it('2a. FitsWorkspace.destroy() disconnects swipePill ResizeObserver on axisGroupEl', async () => {
    await withDom(async ({ document }) => {
      const roTracker = installTrackingResizeObserver();
      try {
        const fw = new FitsWorkspace();
        document.body.appendChild(fw.el);
        const axisGroup = fw.el.querySelector<HTMLElement>('[data-slot="axis-select"]');
        assert.ok(axisGroup, 'Expected axis-select container');
        const axisObservers = roTracker.instances.filter((r) => r.observed.includes(axisGroup));
        assert.equal(axisObservers.length, 1, 'Expected swipePill ResizeObserver observing axisGroupEl');
        assert.equal(axisObservers[0].disconnected, 0);

        fw.destroy();
        assert.equal(
          axisObservers[0].disconnected,
          1,
          'FitsWorkspace.destroy() must call disconnectSwipePillIndicator(this.axisGroupEl)',
        );
      } finally {
        roTracker.restore();
      }
    });
  });

  it('2b. LabsHubModal disconnects swipePill ResizeObserver on close()/destroy() and cancels pending open() RAF', async () => {
    await withDom(async ({ document }) => {
      const roTracker = installTrackingResizeObserver();
      const raf = installManualRaf();
      let modal: LabsHubModal | null = null;
      try {
        modal = new LabsHubModal({});
        document.body.appendChild(modal.el);
        const tabsWrap = modal.el.querySelector<HTMLElement>('[data-slot="tabs"]');
        assert.ok(tabsWrap, 'Expected LabsHubModal tabsWrap');

        modal.open();
        const tabObserversAfterOpen = roTracker.instances.filter((r) => r.observed.includes(tabsWrap));
        assert.equal(tabObserversAfterOpen.length, 1);
        assert.equal(tabObserversAfterOpen[0].disconnected, 0);
        assert.equal(raf.pendingCount(), 1, 'open() schedules one RAF');

        // Closing before RAF fires must disconnect the observer and cancel the open RAF
        modal.close({ silent: true, restoreFocus: false });
        assert.equal(tabObserversAfterOpen[0].disconnected, 1);
        assert.equal(raf.pendingCount(), 0, 'close() must cancel pending open() RAF');
        raf.flushAll();
        assert.equal(
          roTracker.instances.filter((r) => r.observed.includes(tabsWrap)).length,
          1,
          'cancelled open() RAF must not recreate ResizeObserver after close()',
        );

        // Reopen, flush RAF, then destroy() before another open RAF fires
        modal.open();
        assert.equal(
          roTracker.instances.filter((r) => r.observed.includes(tabsWrap)).length,
          2,
        );
        modal.destroy();
        assert.equal(
          roTracker.instances.filter((r) => r.observed.includes(tabsWrap))[1].disconnected,
          1,
          'destroy() must disconnect swipePill ResizeObserver',
        );
        assert.equal(raf.pendingCount(), 0, 'destroy() must cancel pending open() RAF');
        raf.flushAll();
        assert.equal(
          roTracker.instances.filter((r) => r.observed.includes(tabsWrap)).length,
          2,
          'post-destroy RAF flush must not recreate ResizeObserver',
        );
      } finally {
        modal?.destroy();
        raf.restore();
        roTracker.restore();
      }
    });
  });

  it('2c & 3. SpectraPane cancels viewSwipePill RAF, disconnects swipePill ResizeObserver, and guards resize() on destroy()', async () => {
    await withDom(async ({ document }) => {
      const roTracker = installTrackingResizeObserver();
      const raf = installManualRaf();
      let pane: SpectraPane | null = null;
      try {
        pane = new SpectraPane({ deferInitialCast: true });
        document.body.appendChild(pane.el);
        const viewTablist = pane.el.querySelector<HTMLElement>('[data-slot="spectra-view-tablist"]');
        assert.ok(viewTablist, 'Expected spectra-view-tablist');

        // Destroy BEFORE the initial bindEvents() RAF fires: must cancel RAF and never allocate ResizeObserver
        assert.ok(raf.pendingCount() >= 1, 'bindEvents() queues viewSwipePill RAF');
        pane.destroy();
        assert.equal(raf.pendingCount(), 0, 'SpectraPane.destroy() must cancel all queued RAFs');
        raf.flushAll();
        assert.equal(
          roTracker.instances.filter((r) => r.observed.includes(viewTablist)).length,
          0,
          'cancelled viewSwipePill RAF must not allocate ResizeObserver post-destroy',
        );
        // Calling resize() after destroy() must be a safe no-op
        assert.doesNotThrow(() => pane!.resize());
      } finally {
        pane?.destroy();
        raf.restore();
        roTracker.restore();
      }
    });

    // Also verify when RAF HAS already fired before destroy(), destroy() disconnects the ResizeObserver
    await withDom(async ({ document }) => {
      const roTracker = installTrackingResizeObserver();
      const raf = installManualRaf();
      let pane: SpectraPane | null = null;
      try {
        pane = new SpectraPane({ deferInitialCast: true });
        document.body.appendChild(pane.el);
        const viewTablist = pane.el.querySelector<HTMLElement>('[data-slot="spectra-view-tablist"]');
        assert.ok(viewTablist);

        raf.flushAll();
        const tabObservers = roTracker.instances.filter((r) => r.observed.includes(viewTablist));
        assert.equal(tabObservers.length, 1, 'Expected ResizeObserver attached after viewSwipePill RAF');
        assert.equal(tabObservers[0].disconnected, 0);

        pane.destroy();
        assert.equal(
          tabObservers[0].disconnected,
          1,
          'SpectraPane.destroy() must disconnect swipePill ResizeObserver on viewTablistEl',
        );
      } finally {
        pane?.destroy();
        raf.restore();
        roTracker.restore();
      }
    });

    // Structural guard ensuring SpectraPane has no untracked resize RAFs in syncInspector() or bindEvents()
    const spectraSrc = readUi('src/components/SpectraPane.ts');
    assert.doesNotMatch(
      spectraSrc,
      /requestAnimationFrame\(\(\)\s*=>\s*this\.resize\(\)\)/,
      'SpectraPane must route resize RAFs through scheduleResize()',
    );
    assert.doesNotMatch(
      spectraSrc,
      /requestAnimationFrame\(syncViewSwipePill\)/,
      'SpectraPane must track viewSwipePillRafId so it can be cancelled in destroy()',
    );
    assert.match(spectraSrc, /resize\(\):\s*void\s*\{\s*if\s*\(this\.destroyed\)\s*return;/);
  });

  it('4. LabView revokes blob URLs on job re-render and never creates leaked URLs after destroy() or superseded render', async () => {
    await withDom(async ({ document }) => {
      const origGetLab = labApi.getLab;
      const origGetSession = labApi.getSession;
      const origSessions = labApi.sessions;
      const origJob = labApi.job;
      const origRun = labApi.run;
      const origFileBlob = labApi.fileBlob;
      const origCreateObjectURL = globalThis.URL.createObjectURL;
      const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

      let urlSeq = 0;
      const createdUrls: string[] = [];
      const revokedUrls: string[] = [];
      (globalThis.URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = () => {
        const u = `blob:labview-test-${++urlSeq}`;
        createdUrls.push(u);
        return u;
      };
      (globalThis.URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = (u: string) => {
        revokedUrls.push(u);
      };

      const manifest: LabManifest = {
        id: 'test-lab',
        name: 'Test Lab',
        summary: 'Test',
        upstream: { package: 'testpkg', import: 'testpkg', citation: '' },
        inputs: [],
        options: [],
        actions: [{ id: 'run', label: 'Run', entry: 'run', timeout_s: 60, outputs: [] }],
      };

      const makeJob = (jobId: string): LabJobView => ({
        job: { job_id: jobId, toolkit: 'test-lab', action: 'run', status: 'succeeded' },
        progress: 1,
        stage: 'done',
        engines: [{ step: 'run', package: 'testpkg', version: '1.0.0' }],
        artifacts: [{ type: 'figure', path: `${jobId}.png`, label: `Fig ${jobId}` }],
        messages: [],
        summary: null,
        log_tail: '',
      });

      let currentJob = makeJob('job-1');
      let resolvePendingBlob: ((b: Blob) => void) | null = null;
      let holdNextBlob = false;

      labApi.getLab = async () => ({
        manifest,
        engine: { available: true, package: 'testpkg', version: '1.0.0', python: 'python3' },
      });
      labApi.getSession = async () => null;
      labApi.sessions = async () => [];
      labApi.job = async () => currentJob;
      labApi.run = async () => ({ job_id: currentJob.job.job_id });
      labApi.fileBlob = () => {
        if (holdNextBlob) {
          holdNextBlob = false;
          return new Promise<Blob>((res) => {
            resolvePendingBlob = res;
          });
        }
        return Promise.resolve(new Blob(['png-bytes'], { type: 'image/png' }));
      };

      let view: LabView | null = null;
      try {
        view = new LabView('test-lab');
        document.body.appendChild(view.el);
        await view.load();

        // Trigger job-1 run & render
        const runBtn = view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]');
        assert.ok(runBtn);
        runBtn.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual(createdUrls, ['blob:labview-test-1']);
        assert.deepEqual(revokedUrls, []);

        // Trigger job-2 run & render -> job-1 blob URL must be revoked BEFORE job-2 creates blob-2
        currentJob = makeJob('job-2');
        view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual(createdUrls, ['blob:labview-test-1', 'blob:labview-test-2']);
        assert.deepEqual(revokedUrls, ['blob:labview-test-1'], 'Re-rendering a new job must revoke prior object URLs');

        // Trigger job-3 with in-flight fileBlob, supersede with job-4 -> late job-3 resolution must not create URL
        currentJob = makeJob('job-3');
        holdNextBlob = true;
        view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.click();
        await new Promise((r) => setTimeout(r, 20));
        const resolveJob3Blob = resolvePendingBlob as ((b: Blob) => void) | null;
        assert.ok(resolveJob3Blob, 'fileBlob should be in-flight for job-3');
        resolvePendingBlob = null;

        currentJob = makeJob('job-4');
        view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.click();
        await new Promise((r) => setTimeout(r, 20));
        assert.deepEqual(createdUrls, ['blob:labview-test-1', 'blob:labview-test-2', 'blob:labview-test-3']);
        assert.deepEqual(revokedUrls, ['blob:labview-test-1', 'blob:labview-test-2']);

        resolveJob3Blob(new Blob(['stale-job3'], { type: 'image/png' }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(
          createdUrls.length,
          3,
          'Superseded job-3 fileBlob resolution must not call URL.createObjectURL()',
        );

        // Trigger job-5 with in-flight fileBlob, then destroy() before fileBlob resolves
        currentJob = makeJob('job-5');
        holdNextBlob = true;
        view.el.querySelector<HTMLButtonElement>('[data-lab-run="run"]')?.click();
        await new Promise((r) => setTimeout(r, 20));
        const resolveJob5Blob = resolvePendingBlob as ((b: Blob) => void) | null;
        assert.ok(resolveJob5Blob, 'fileBlob should be in-flight for job-5');

        view.destroy();
        assert.deepEqual(
          revokedUrls,
          ['blob:labview-test-1', 'blob:labview-test-2', 'blob:labview-test-3'],
          'destroy() must revoke active object URLs',
        );

        // Now resolve the in-flight fileBlob after destroy(): must NOT call URL.createObjectURL()
        resolveJob5Blob(new Blob(['late-bytes'], { type: 'image/png' }));
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(
          createdUrls.length,
          3,
          'Post-destroy fileBlob resolution must not call URL.createObjectURL()',
        );
      } finally {
        view?.destroy();
        labApi.getLab = origGetLab;
        labApi.getSession = origGetSession;
        labApi.sessions = origSessions;
        labApi.job = origJob;
        labApi.run = origRun;
        labApi.fileBlob = origFileBlob;
        globalThis.URL.createObjectURL = origCreateObjectURL;
        globalThis.URL.revokeObjectURL = origRevokeObjectURL;
      }
    });
  });
});
