import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  disconnectSwipePillIndicator,
  syncSwipePillIndicator,
} from '../lib/swipePill';

const UI_ROOT = process.cwd();

function readUiFile(relPath: string): string {
  return readFileSync(resolve(UI_ROOT, relPath), 'utf8');
}

describe('Wave 111C — Frontend Memory Leaks, Uncleaned Listeners/RAFs & Async Races', () => {
  it('W111C-01: AnalysisView.destroy() disposes obsPicker, aborts obsCrossmatchAbort, and cancels resize RAFs', () => {
    const src = readUiFile('src/components/AnalysisView.ts');
    assert.match(src, /private destroyed = false;/);
    assert.match(src, /private resizeRafId: number \| null = null;/);
    assert.match(src, /private profilesResizeRafId: number \| null = null;/);
    assert.match(
      src,
      /destroy\(\): void \{[\s\S]*?this\.destroyed = true;[\s\S]*?cancelAnimationFrame\(this\.resizeRafId\);[\s\S]*?cancelAnimationFrame\(this\.profilesResizeRafId\);[\s\S]*?this\.obsPicker\?\.dispose\(\);[\s\S]*?this\.obsCrossmatchAbort\?\.abort\(\);/,
      'AnalysisView.destroy() must dispose obsPicker, abort obsCrossmatchAbort, and cancel pending RAFs',
    );
    assert.doesNotMatch(
      src,
      /requestAnimationFrame\(\(\) => this\.(?:profilesPanel\.)?resize\(\)\)/,
      'AnalysisView must not leave untracked resize RAF callbacks',
    );
  });

  it('W111C-02: SpectraPane guards async AnalysisView mount with destroyed, aborts localSurveyAbort, clears xcorrHoverTimer, and cancels resize RAFs', () => {
    const src = readUiFile('src/components/SpectraPane.ts');
    assert.match(src, /private destroyed = false;/);
    assert.match(
      src,
      /async ensureAnalysisViewLoaded\(\): Promise<AnalysisView \| null> \{\s*if \(this\.destroyed\) return null;[\s\S]*?\.then\(\(\{ AnalysisView \}\) => \{\s*if \(this\.destroyed\) return null;/,
      'ensureAnalysisViewLoaded must abort instantiation if SpectraPane was destroyed while loading',
    );
    assert.match(
      src,
      /destroy\(\): void \{[\s\S]*?this\.destroyed = true;[\s\S]*?cancelAnimationFrame\(this\.resizeRafId\);[\s\S]*?cancelAnimationFrame\(this\.analysisResizeRafId\);[\s\S]*?this\.localSurveyAbort\?\.abort\(\);[\s\S]*?window\.clearTimeout\(this\.xcorrHoverTimer\);/,
      'SpectraPane.destroy() must cancel resize RAFs, abort localSurveyAbort, and clear xcorrHoverTimer',
    );
  });

  it('W111C-03: FitsWorkspace.loadFitsFile and loadDs9RegionsFile advance monotonic generation before awaiting and guard destroyed', () => {
    const src = readUiFile('src/components/FitsWorkspace.ts');
    assert.match(
      src,
      /async loadFitsFile\(file: File\): Promise<boolean> \{\s*if \(this\.destroyed\) return false;\s*const loadGen = \(this\.fetchGen = \(this\.fetchGen \?\? 0\) \+ 1\);[\s\S]*?let buf = await file\.arrayBuffer\(\);\s*if \(this\.destroyed \|\| loadGen !== this\.fetchGen\) return false;[\s\S]*?decompressGzipBuffer\(buf, MAX_DROPPED_FITS_BYTES\);\s*if \(this\.destroyed \|\| loadGen !== this\.fetchGen\) return false;/,
      'loadFitsFile must advance fetchGen before awaiting file I/O and drop stale/post-destroy completions',
    );
    assert.match(
      src,
      /async loadDs9RegionsFile\(file: File\): Promise<boolean> \{\s*if \(this\.destroyed\) return false;\s*const loadGen = \(this\.ds9LoadGen = \(this\.ds9LoadGen \?\? 0\) \+ 1\);[\s\S]*?const text = await file\.text\(\);\s*if \(this\.destroyed \|\| loadGen !== this\.ds9LoadGen\) return false;/,
      'loadDs9RegionsFile must advance ds9LoadGen before awaiting file.text() and drop stale/post-destroy completions',
    );
    assert.match(
      src,
      /destroy\(\): void \{[\s\S]*?this\.fetchGen = \(this\.fetchGen \?\? 0\) \+ 1;\s*this\.ds9LoadGen = \(this\.ds9LoadGen \?\? 0\) \+ 1;/,
      'FitsWorkspace.destroy() must invalidate both fetchGen and ds9LoadGen',
    );
  });

  it('W111C-04: ExportModal invalidates preview cache on close/dispose, tracks copyCitationsTimer, and cancels focusRafId', () => {
    const src = readUiFile('src/components/ExportModal.ts');
    assert.match(src, /private copyCitationsTimer: number \| null = null;/);
    assert.match(src, /private focusRafId: number \| null = null;/);
    assert.match(
      src,
      /close\(opts: \{ silent\?: boolean \} = \{\}\): void \{\s*this\.abortPendingExports\(\);\s*this\.clearPreviewCache\(\);[\s\S]*?cancelAnimationFrame\(this\.focusRafId\);/,
      'ExportModal.close() must invalidate previewReqId/cache and cancel pending focus RAF',
    );
    assert.match(
      src,
      /dispose\(\): void \{[\s\S]*?this\.clearPreviewCache\(\);[\s\S]*?cancelAnimationFrame\(this\.focusRafId\);[\s\S]*?window\.clearTimeout\(this\.copyCitationsTimer\);/,
      'ExportModal.dispose() must clear preview cache, cancel focusRafId, and clear copyCitationsTimer',
    );
  });

  it('W111C-05: Viewport3D.waitForReady and captureFrameDataUrl bail out immediately after dispose()', () => {
    const src = readUiFile('src/components/Viewport3D.ts');
    assert.match(
      src,
      /captureFrameDataUrl\(timeoutMs = 5000\): Promise<string \| null> \{\s*if \(this\.disposed \|\| this\.destroyed \|\| !this\.iframe \|\| !this\.iframe\.contentWindow\) \{/,
      'captureFrameDataUrl must return null immediately if disposed/destroyed',
    );
    assert.match(
      src,
      /waitForReady\(timeoutMs = 8000, signal\?: AbortSignal\): Promise<boolean> \{\s*if \(this\.disposed \|\| this\.destroyed \|\| signal\?\.aborted\) return Promise\.resolve\(false\);/,
      'waitForReady must return false immediately without registering a timer/waiter if disposed/destroyed',
    );
  });

  it('W111C-06: MapPanel aborts downloadFits on destroy, clears errorFlashTimer, and cancels resizeRafId', () => {
    const src = readUiFile('src/components/MapPanel.ts');
    assert.match(src, /private fitsDownloadAbort: AbortController \| null = null;/);
    assert.match(src, /private resizeRafId: number \| null = null;/);
    assert.match(src, /private errorFlashTimer: number \| null = null;/);
    assert.match(
      src,
      /destroy\(\): void \{[\s\S]*?this\.destroyed = true;[\s\S]*?cancelAnimationFrame\(this\.resizeRafId\);[\s\S]*?window\.clearTimeout\(this\.errorFlashTimer\);[\s\S]*?this\.fitsDownloadAbort\?\.abort\(\);/,
      'MapPanel.destroy() must cancel resizeRafId, clear errorFlashTimer, and abort fitsDownloadAbort',
    );
  });

  it('W111C-07: RadialProfilesPanel tracks exportFlashTimers and resizeRafId and cleans them up on destroy()', () => {
    const src = readUiFile('src/components/RadialProfilesPanel.ts');
    assert.match(src, /private resizeRafId: number \| null = null;/);
    assert.match(src, /private exportFlashTimers = new Set<number>\(\);/);
    assert.match(
      src,
      /destroy\(\): void \{[\s\S]*?this\.destroyed = true;[\s\S]*?cancelAnimationFrame\(this\.resizeRafId\);[\s\S]*?for \(const timerId of this\.exportFlashTimers\) \{\s*window\.clearTimeout\(timerId\);\s*\}/,
      'RadialProfilesPanel.destroy() must cancel resizeRafId and clear all exportFlashTimers',
    );
  });

  it('W111C-08: Observatory2DInspector cancels drawerRafId/pvRafId and aborts exportFitsAbort on destroy()', () => {
    const src = readUiFile('src/components/Observatory2DInspector.ts');
    assert.match(src, /private exportFitsAbort: AbortController \| null = null;/);
    assert.match(src, /private drawerRafId: number \| null = null;/);
    assert.match(src, /private pvRafId: number \| null = null;/);
    assert.match(
      src,
      /destroy\(\): void \{[\s\S]*?this\.destroyed = true;[\s\S]*?cancelAnimationFrame\(this\.drawerRafId\);[\s\S]*?cancelAnimationFrame\(this\.pvRafId\);[\s\S]*?this\.exportFitsAbort\?\.abort\(\);/,
      'Observatory2DInspector.destroy() must cancel drawerRafId/pvRafId and abort exportFitsAbort',
    );
  });

  it('W111C-09: swipePill auto-disconnects ResizeObserver when container detaches and supports explicit disconnectSwipePillIndicator()', () => {
    let disconnectCount = 0;
    let observeCount = 0;
    let lastCb: (() => void) | null = null;

    class MockResizeObserver {
      constructor(cb: () => void) {
        lastCb = cb;
      }
      observe(): void {
        observeCount += 1;
      }
      disconnect(): void {
        disconnectCount += 1;
      }
      unobserve(): void {}
    }

    const origRO = globalThis.ResizeObserver;
    const origDoc = globalThis.document;
    try {
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = MockResizeObserver;
      const indicator = {
        className: '',
        style: { opacity: '', width: '', height: '', transform: '' },
        setAttribute() {},
      };
      (globalThis as unknown as { document: unknown }).document = {
        createElement: () => indicator,
      };

      const activeBtn = {
        offsetLeft: 10,
        offsetTop: 2,
        offsetWidth: 64,
        offsetHeight: 24,
      } as unknown as HTMLElement;

      const containerA = {
        isConnected: true,
        querySelector: () => indicator,
        prepend() {},
        contains: (el: unknown) => el === activeBtn,
      } as unknown as HTMLElement;

      syncSwipePillIndicator(containerA, activeBtn);
      assert.equal(observeCount, 1);
      assert.equal(disconnectCount, 0);

      // Simulate container detachment before next ResizeObserver notification
      (containerA as unknown as { isConnected: boolean }).isConnected = false;
      assert.ok(lastCb, 'ResizeObserver callback should be registered');
      (lastCb as () => void)();
      assert.equal(disconnectCount, 1, 'Detached container must auto-disconnect its ResizeObserver');

      // Explicit disconnectSwipePillIndicator path
      const containerB = {
        isConnected: true,
        querySelector: () => indicator,
        prepend() {},
        contains: (el: unknown) => el === activeBtn,
      } as unknown as HTMLElement;
      syncSwipePillIndicator(containerB, activeBtn);
      assert.equal(observeCount, 2);
      disconnectSwipePillIndicator(containerB);
      assert.equal(disconnectCount, 2, 'disconnectSwipePillIndicator must disconnect ResizeObserver');
      // Idempotent second disconnect
      disconnectSwipePillIndicator(containerB);
      assert.equal(disconnectCount, 2);
    } finally {
      (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = origRO;
      (globalThis as unknown as { document: unknown }).document = origDoc;
    }
  });
});
