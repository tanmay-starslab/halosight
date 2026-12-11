import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { FitsWorkspace } from '../components/FitsWorkspace';
import { SpectraPane } from '../components/SpectraPane';
import { withDom } from '../test/domHarness';
import {
  KeyedAbortController,
  createDebouncedAbortableTask,
  createInFlightTracker,
  createLinkedAbort,
  isAbortError,
} from '../api/requestScheduler';

const UI_ROOT = path.resolve(process.cwd(), 'src');

function readUiFile(relPath: string): string {
  return fs.readFileSync(path.join(UI_ROOT, relPath), 'utf8');
}

describe('Wave 161 Non-Blocking Loading, AbortController Cancellation & Stale-While-Revalidate', () => {
  it('KeyedAbortController immediately aborts superseded requests for the same slot', () => {
    const registry = new KeyedAbortController();
    const first = registry.next('maps-render');
    assert.equal(first.signal.aborted, false);
    assert.equal(registry.isCurrent('maps-render', first), true);

    const second = registry.next('maps-render');
    assert.equal(first.signal.aborted, true, 'First request must be aborted when superseded');
    assert.equal(registry.isCurrent('maps-render', first), false);
    assert.equal(second.signal.aborted, false);
    assert.equal(registry.isCurrent('maps-render', second), true);

    // Independent key stays active (cross-workspace concurrency)
    const spectraCtrl = registry.next('sightline-ray');
    assert.equal(second.signal.aborted, false);
    assert.equal(spectraCtrl.signal.aborted, false);
    assert.equal(registry.activeSize, 2);

    assert.equal(registry.abort('maps-render'), true);
    assert.equal(second.signal.aborted, true);
    assert.equal(spectraCtrl.signal.aborted, false);

    registry.abortAll();
    assert.equal(spectraCtrl.signal.aborted, true);
    assert.equal(registry.activeSize, 0);
  });

  it('createLinkedAbort cancels when either a newer cancelKey supersedes or externalSignal aborts', () => {
    const registry = new KeyedAbortController();
    const ext1 = new AbortController();
    const linked1 = createLinkedAbort(registry, 'velocity-xcorr', ext1.signal);
    assert.ok(linked1.signal);
    assert.equal(linked1.signal.aborted, false);

    // Superseding via same cancelKey aborts linked1
    const ext2 = new AbortController();
    const linked2 = createLinkedAbort(registry, 'velocity-xcorr', ext2.signal);
    assert.equal(linked1.signal.aborted, true);
    assert.equal(linked2.signal?.aborted, false);

    // Aborting external signal aborts linked2
    ext2.abort();
    assert.equal(linked2.signal?.aborted, true);

    linked1.cleanup();
    linked2.cleanup();
    assert.equal(isAbortError(new DOMException('Aborted', 'AbortError')), true);
    assert.equal(isAbortError(new Error('Network failed')), false);
  });

  it('createDebouncedAbortableTask collapses rapid scrubs and aborts superseded in-flight work', async () => {
    const calls: Array<{ value: number; signal: AbortSignal }> = [];
    const task = createDebouncedAbortableTask(
      async (signal: AbortSignal, value: number) => {
        calls.push({ value, signal });
        await new Promise((resolve) => setTimeout(resolve, 60));
      },
      { delayMs: 25, abortOnTrigger: true },
    );

    // Rapid slider drag burst: only the last value should fire after debounce
    task.trigger(1);
    task.trigger(2);
    task.trigger(3);
    assert.equal(task.isPending(), true);
    assert.equal(calls.length, 0);

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].value, 3);
    assert.equal(calls[0].signal.aborted, false);

    // New scrub while call #1 is still in flight must immediately abort call #1
    task.trigger(4);
    assert.equal(calls[0].signal.aborted, true);

    // Flush dispatches immediately
    task.flush(5);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].value, 5);
    assert.equal(calls[1].signal.aborted, false);

    task.cancel();
    assert.equal(calls[1].signal.aborted, true);
    assert.equal(task.isPending(), false);
  });

  it('inFlightTracker supports concurrent cross-workspace jobs and cleans up on error', async () => {
    const tracker = createInFlightTracker(() => 1000);
    const seenCounts: number[] = [];
    const unsub = tracker.subscribe((snap) => seenCounts.push(snap.activeCount));

    const doneFits = tracker.begin({
      key: 'fits-2d-map',
      label: 'Computing 2D map…',
      workspace: 'fits',
    });
    const doneSpectra = tracker.begin({
      key: 'sightline-ray',
      label: 'Updating spectrum…',
      workspace: 'spectra',
    });

    assert.equal(tracker.getSnapshot().activeCount, 2);
    assert.equal(tracker.getSnapshot().primaryLabel, 'Updating spectrum…');

    // Finishing FITS leaves Spectra running (non-blocking concurrency)
    doneFits();
    // Idempotent second call
    doneFits();
    assert.equal(tracker.getSnapshot().activeCount, 1);
    assert.equal(tracker.getSnapshot().primaryLabel, 'Updating spectrum…');

    // track() always releases even on rejection
    await assert.rejects(
      tracker.track(
        { key: 'volume-cube', label: 'Updating 3D volume…', workspace: 'cgm' },
        async () => {
          assert.equal(tracker.getSnapshot().activeCount, 2);
          throw new Error('simulated failure');
        },
      ),
      /simulated failure/,
    );
    assert.equal(tracker.getSnapshot().activeCount, 1);

    doneSpectra();
    assert.equal(tracker.getSnapshot().activeCount, 0);
    assert.equal(tracker.getSnapshot().primaryLabel, null);
    assert.ok(seenCounts.includes(2));
    assert.equal(seenCounts[seenCounts.length - 1], 0);
    unsub();
  });

  it('nonblocking-loading.css enforces non-blocking pointer-events, shimmer animation, dark/light themes, and reduced-motion', () => {
    const css = readUiFile('styles/nonblocking-loading.css');
    assert.match(css, /\.cgs-loading-hairline\s*\{[\s\S]*?pointer-events:\s*none;/);
    assert.match(css, /\.cgs-computing-pill\s*\{[\s\S]*?pointer-events:\s*none;/);
    assert.match(css, /\.cgs-computing-pill--inline\s*\{/);
    assert.match(css, /@keyframes\s+cgsHairlineSlide\b/);
    assert.match(css, /@keyframes\s+cgsComputingShimmer\b/);
    assert.match(css, /\[data-theme='light'\]\s+\.cgs-computing-pill\s*\{/);
    assert.match(css, /\[data-theme='light'\]\s+\.cgs-loading-hairline\s*\{/);
    assert.match(css, /\.cgs-stale-surface\.is-stale-loading\s*>\s*canvas\s*\{[\s\S]*?pointer-events:\s*auto;/);
    assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  });

  it('FitsWorkspace, SpectraPane, Viewport3D, and StatusBar wire stale-while-revalidate indicators and rAF/abort hygiene', () => {
    const fitsSrc = readUiFile('components/FitsWorkspace.ts');
    assert.match(fitsSrc, /cgs-stale-surface/);
    assert.match(fitsSrc, /scheduleRedraw\(\): void/);
    assert.match(fitsSrc, /this\.levelsAbort\?\.abort\(\)/);
    assert.match(fitsSrc, /inFlightTracker\.begin/);

    const spectraSrc = readUiFile('components/SpectraPane.ts');
    assert.match(spectraSrc, /this\.xcorrAbort\?\.abort\(\)/);
    assert.match(spectraSrc, /private scheduleCast\(debounceMs = 0\): void/);
    assert.match(spectraSrc, /private setStaleLoadingUi\(active: boolean\): void/);

    const spectraCss = readUiFile('styles/spectra-observatory.css');
    assert.match(spectraCss, /\.spectra-canvas-wrap\.is-stale-loading\s*>\s*canvas\s*\{[\s\S]*?pointer-events:\s*auto;/);

    const v3dSrc = readUiFile('components/Viewport3D.ts');
    assert.match(v3dSrc, /data-slot', 'v3d-loading-hairline'/);
    assert.match(v3dSrc, /@keyframes v3dChipShimmer/);

    const statusBarSrc = readUiFile('components/StatusBar.ts');
    assert.match(statusBarSrc, /data-slot="sb-computing-pill"/);
    assert.match(statusBarSrc, /inFlightTracker\.subscribe/);
  });

  it('mounted FitsWorkspace and SpectraPane carry a hidden aria-hidden loading hairline and a polite hidden computing pill', async () => {
    await withDom(async ({ document }) => {
      const fits = new FitsWorkspace();
      const pane = new SpectraPane({ deferInitialCast: true });
      document.body.append(fits.el, pane.el);
      try {
        for (const [root, hair, pill] of [
          [fits.el, 'fits-loading-hairline', 'fits-computing-pill'],
          [pane.el, 'spectra-loading-hairline', 'spectra-computing-pill'],
        ] as const) {
          const h = root.querySelector<HTMLElement>(`[data-slot="${hair}"]`);
          assert.ok(h, `${hair} missing`);
          assert.equal(h.hidden, true);
          assert.equal(h.getAttribute('aria-hidden'), 'true');
          assert.ok(h.classList.contains('cgs-loading-hairline'));
          const p = root.querySelector<HTMLElement>(`[data-slot="${pill}"]`);
          assert.ok(p, `${pill} missing`);
          assert.equal(p.hidden, true);
          assert.equal(p.getAttribute('role'), 'status');
          assert.equal(p.getAttribute('aria-live'), 'polite');
        }
      } finally {
        pane.destroy();
        fits.destroy();
      }
    });
  });
});
