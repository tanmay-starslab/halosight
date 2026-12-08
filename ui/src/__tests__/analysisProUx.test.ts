import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  AnalysisHistory,
  DEFAULT_ANALYSIS_HISTORY_LIMIT,
  analysisSnapshotsEqual,
  cloneAnalysisSnapshot,
  resolveAnalysisHistoryShortcut,
  type AnalysisHistorySnapshot,
} from '../lib/analysisHistory';

const UI_ROOT = path.resolve(process.cwd(), 'src');

function readUiFile(relPath: string): string {
  return fs.readFileSync(path.join(UI_ROOT, relPath), 'utf8');
}

function makeSnapshot(overrides: Partial<AnalysisHistorySnapshot> = {}): AnalysisHistorySnapshot {
  return {
    analysisMode: 'radial-phase',
    selectedIon: 'OVI',
    selectedIonX: 'HI',
    fcThreshold: 13.5,
    phaseColorMode: 'metallicity',
    phaseColormap: 'viridis',
    phaseColormapInverted: false,
    phaseVmin: null,
    phaseVmax: null,
    showCloudyContours: true,
    showCloudyRatio: true,
    selectedCloudyModel: 'c17-fg11',
    showMapFc: false,
    ...overrides,
  };
}

describe('Wave 166A Analysis Workspace Pro-Studio UX', () => {
  describe('AnalysisHistory bounded undo/redo stack', () => {
    it('starts clean, deduplicates consecutive identical snapshots, and clones defensively', () => {
      const init = makeSnapshot();
      const history = new AnalysisHistory(init);

      assert.equal(history.maxSize, DEFAULT_ANALYSIS_HISTORY_LIMIT);
      assert.equal(history.maxSize, 50);
      assert.equal(history.canUndo, false);
      assert.equal(history.canRedo, false);
      assert.equal(history.undoCount, 0);
      assert.equal(history.redoCount, 0);

      // Mutating caller object or returned snapshot must not mutate internal state
      init.phaseColormap = 'inferno';
      assert.equal(history.current().phaseColormap, 'viridis');

      const cur = history.current();
      cur.selectedIon = 'CIV';
      assert.equal(history.current().selectedIon, 'OVI');

      // Committing identical state is a no-op
      assert.equal(history.commit(makeSnapshot()), false);
      assert.equal(history.undoCount, 0);

      // Committing a colormap change records exactly one entry
      assert.equal(history.commit(makeSnapshot({ phaseColormap: 'inferno' })), true);
      assert.equal(history.undoCount, 1);
      assert.equal(history.canUndo, true);
      assert.equal(history.canRedo, false);

      // Repeating identical state does not add a duplicate entry
      assert.equal(history.commit(makeSnapshot({ phaseColormap: 'inferno' })), false);
      assert.equal(history.undoCount, 1);
    });

    it('supports multi-step undo/redo and clears redo stack on branching commit', () => {
      const history = new AnalysisHistory(makeSnapshot());

      history.commit(makeSnapshot({ phaseColormap: 'magma', phaseColormapInverted: true }));
      history.commit(makeSnapshot({ phaseColormap: 'magma', phaseColormapInverted: true, phaseVmin: -2.0, phaseVmax: 0.1 }));
      history.commit(makeSnapshot({ analysisMode: 'fc-ion', selectedIon: 'CIV', fcThreshold: 14.2 }));

      assert.equal(history.undoCount, 3);
      assert.equal(history.redoCount, 0);

      const u1 = history.undo();
      assert.ok(u1);
      assert.equal(u1.analysisMode, 'radial-phase');
      assert.equal(u1.phaseVmin, -2.0);
      assert.equal(u1.phaseVmax, 0.1);
      assert.equal(history.undoCount, 2);
      assert.equal(history.redoCount, 1);

      const u2 = history.undo();
      assert.ok(u2);
      assert.equal(u2.phaseColormap, 'magma');
      assert.equal(u2.phaseColormapInverted, true);
      assert.equal(u2.phaseVmin, null);
      assert.equal(history.undoCount, 1);
      assert.equal(history.redoCount, 2);

      // Redo steps forward cleanly
      const r1 = history.redo();
      assert.ok(r1);
      assert.equal(r1.phaseVmin, -2.0);
      assert.equal(history.undoCount, 2);
      assert.equal(history.redoCount, 1);

      // New commit after undo clears redo history
      assert.equal(history.commit(makeSnapshot({ phaseColormap: 'RdBu', phaseVmin: -1.5, phaseVmax: 1.5 })), true);
      assert.equal(history.canRedo, false);
      assert.equal(history.redoCount, 0);
      assert.equal(history.redo(), null);
    });

    it('enforces the 50-snapshot capacity bound by evicting oldest entries', () => {
      const history = new AnalysisHistory(makeSnapshot({ fcThreshold: 10.0 }), 50);

      for (let i = 1; i <= 65; i++) {
        history.commit(makeSnapshot({ fcThreshold: Number((10 + i * 0.1).toFixed(2)) }));
      }

      assert.equal(history.undoCount, 50);
      assert.equal(history.current().fcThreshold, 16.5);

      let steps = 0;
      let last: AnalysisHistorySnapshot | null = null;
      while (history.canUndo) {
        last = history.undo();
        steps++;
      }
      assert.equal(steps, 50);
      assert.ok(last);
      // Entry 0..14 were evicted; oldest retained snapshot is i = 15 (11.5)
      assert.equal(last.fcThreshold, 11.5);
      assert.equal(history.undo(), null);
    });

    it('sanitizes non-finite range values and supports reset()', () => {
      const cloned = cloneAnalysisSnapshot(
        makeSnapshot({
          phaseVmin: Number.NaN,
          phaseVmax: Number.POSITIVE_INFINITY,
          fcThreshold: 13.5,
        }),
      );
      assert.equal(cloned.phaseVmin, null);
      assert.equal(cloned.phaseVmax, null);
      assert.equal(analysisSnapshotsEqual(cloned, makeSnapshot()), true);

      const history = new AnalysisHistory(makeSnapshot());
      history.commit(makeSnapshot({ selectedIon: 'MgII' }));
      assert.equal(history.canUndo, true);

      history.reset(makeSnapshot({ selectedIon: 'HI' }));
      assert.equal(history.canUndo, false);
      assert.equal(history.canRedo, false);
      assert.equal(history.current().selectedIon, 'HI');
    });
  });

  describe('resolveAnalysisHistoryShortcut scoping rules', () => {
    const activeCtx = {
      isVisible: true,
      hasFocusInsidePane: true,
      isTextInputTarget: false,
      hasOpenModalOverlay: false,
    };

    it('resolves Ctrl/Cmd+Z to undo and Ctrl/Cmd+Shift+Z or Ctrl+Y to redo when Analysis pane has focus', () => {
      assert.equal(
        resolveAnalysisHistoryShortcut(
          { key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false },
          activeCtx,
        ),
        'undo',
      );
      assert.equal(
        resolveAnalysisHistoryShortcut(
          { key: 'z', ctrlKey: false, metaKey: true, shiftKey: false, altKey: false },
          activeCtx,
        ),
        'undo',
      );
      assert.equal(
        resolveAnalysisHistoryShortcut(
          { key: 'Z', ctrlKey: true, metaKey: false, shiftKey: true, altKey: false },
          activeCtx,
        ),
        'redo',
      );
      assert.equal(
        resolveAnalysisHistoryShortcut(
          { key: 'z', ctrlKey: false, metaKey: true, shiftKey: true, altKey: false },
          activeCtx,
        ),
        'redo',
      );
      assert.equal(
        resolveAnalysisHistoryShortcut(
          { key: 'y', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false },
          activeCtx,
        ),
        'redo',
      );
    });

    it('never hijacks text inputs, unfocused panes, hidden panes, or open modal overlays', () => {
      const undoKey = { key: 'z', ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
      assert.equal(resolveAnalysisHistoryShortcut(undoKey, { ...activeCtx, isTextInputTarget: true }), null);
      assert.equal(resolveAnalysisHistoryShortcut(undoKey, { ...activeCtx, hasFocusInsidePane: false }), null);
      assert.equal(resolveAnalysisHistoryShortcut(undoKey, { ...activeCtx, isVisible: false }), null);
      assert.equal(resolveAnalysisHistoryShortcut(undoKey, { ...activeCtx, hasOpenModalOverlay: true }), null);
      assert.equal(
        resolveAnalysisHistoryShortcut({ ...undoKey, altKey: true }, activeCtx),
        null,
      );
      assert.equal(
        resolveAnalysisHistoryShortcut({ ...undoKey, defaultPrevented: true }, activeCtx),
        null,
      );
    });
  });

  describe('AnalysisView Pro-Studio UX wiring', () => {
    it('wires publication phase-diagram colormaps, vmin/vmax, undo/redo, contextual cursors, and non-blocking loading', () => {
      const src = readUiFile('components/AnalysisView.ts');

      // 1. Client-side phase-diagram colormap + vmin/vmax controls
      assert.match(src, /from '\.\.\/lib\/colormaps2d'/);
      assert.match(src, /data-slot="phase-cmap-select"/);
      assert.match(src, /data-slot="phase-cmap-swatch"/);
      assert.match(src, /data-phase-cmap-invert/);
      assert.match(src, /data-slot="phase-vmin"/);
      assert.match(src, /data-slot="phase-vmax"/);
      assert.match(src, /data-phase-range-auto/);
      assert.match(src, /getColormap2DLut\(this\.phaseColormap,\s*this\.phaseColormapInverted,\s*256\)/);

      // 2. Bounded Undo/Redo controls & scoped keyboard shortcuts + destroy cleanup
      assert.match(src, /from '\.\.\/lib\/analysisHistory'/);
      assert.match(src, /data-analysis-undo/);
      assert.match(src, /data-analysis-redo/);
      assert.match(src, /window\.addEventListener\('keydown',\s*this\.onHistoryKeyDownBound\)/);
      assert.match(src, /window\.removeEventListener\('keydown',\s*this\.onHistoryKeyDownBound\)/);
      assert.match(src, /this\.phaseStyleScheduler\?\.cancel\(\)/);

      // 3. Contextual cursors & non-blocking stale-while-revalidate loading UX
      assert.match(src, /data-cursor="crosshair"/);
      assert.match(src, /data-cursor="pointer"/);
      assert.match(src, /data-slot="analysis-loading-hairline"/);
      assert.match(src, /data-slot="analysis-computing-pill"/);
      assert.match(src, /cgs-stale-surface/);
      assert.match(src, /inFlightTracker\.begin/);
      assert.match(src, /this\.clearAllLoadingJobs\(\)/);
      assert.doesNotMatch(
        src,
        /this\.gridEl\.style\.opacity\s*=\s*'0\.55'/,
        'AnalysisView must use non-blocking hairline/shimmer loading instead of dimming the grid to 0.55',
      );

      // 4. Codex review invariants: model propagation on undo/redo, external setter sync, and small-range precision
      assert.match(src, /if \(modelChanged\)\s*\{\s*this\.syncMapPanel\(\);\s*this\.callbacks\.onCloudyModelChange\?\.\(this\.selectedCloudyModel\);\s*\}/);
      assert.match(src, /private syncHistoryAfterExternalChange\(\): void/);
      assert.match(src, /const decimals = Math\.max\(2,\s*Math\.min\(6,\s*Math\.ceil\(-Math\.log10\(span\)\) \+ 1\)\)/);

      // 5. CSS keeps stale loading canvas interactive and respects reduced-motion
      const css = readUiFile('styles/analysis-view.css');
      assert.match(css, /\.analysis-panel\.is-stale-loading\s*>\s*\.analysis-canvas\s*\{[\s\S]*?pointer-events:\s*auto;/);
      assert.match(css, /\.analysis-phase-style-group\s*\{/);
      assert.match(css, /\.analysis-history-group\s*\{/);
    });
  });
});
