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
import { AnalysisView } from '../components/AnalysisView';
import { withDom } from '../test/domHarness';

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

  describe('AnalysisView Pro-Studio UX (mounted)', () => {
    it('renders colormap, range and history controls with cursors, tooltips and a11y names, and undo/redo drive the selected colormap', async () => {
      await withDom(async ({ document }) => {
        const av = new AnalysisView({ onSelectSightline: () => {} });
        document.body.appendChild(av.el);
        try {
          const q = <T extends Element>(sel: string) => av.el.querySelector<T>(sel);

          const cmap = q<HTMLSelectElement>('[data-slot="phase-cmap-select"]');
          assert.ok(cmap);
          assert.ok(q('[data-slot="phase-cmap-swatch"]'));
          assert.ok(q('[data-phase-cmap-invert]'));
          assert.ok(q('[data-slot="phase-vmin"]'));
          assert.ok(q('[data-slot="phase-vmax"]'));
          assert.ok(q('[data-phase-range-auto]'));
          assert.ok(cmap.options.length > 1);

          // Contextual cursors, one tooltip system (data-tip, no native title)
          assert.equal(cmap.getAttribute('data-cursor'), 'pointer');
          assert.ok(cmap.getAttribute('data-tip'));
          assert.equal(cmap.hasAttribute('title'), false);
          const undo = q<HTMLButtonElement>('[data-analysis-undo]')!;
          const redo = q<HTMLButtonElement>('[data-analysis-redo]')!;
          for (const b of [undo, redo]) {
            assert.ok(b.getAttribute('aria-label'));
            assert.ok(b.getAttribute('data-tip'));
            assert.equal(b.hasAttribute('title'), false);
          }
          assert.ok(av.el.querySelector('[data-cursor="crosshair"]'));
          assert.ok(av.el.querySelector('[data-cursor="pointer"]'));

          // Non-blocking loading affordances exist and start hidden; grid is never dimmed to 0.55
          assert.equal(q<HTMLElement>('[data-slot="analysis-loading-hairline"]')!.hidden, true);
          assert.equal(q<HTMLElement>('[data-slot="analysis-computing-pill"]')!.hidden, true);
          assert.notEqual(q<HTMLElement>('.analysis-grid')?.style.opacity, '0.55');

          // Bounded undo/redo through the real controls
          assert.equal(undo.disabled, true);
          assert.equal(redo.disabled, true);
          const initial = cmap.value;
          const next = Array.from(cmap.options).find((o) => o.value !== initial)!.value;
          cmap.value = next;
          cmap.dispatchEvent(new Event('change', { bubbles: true }));
          assert.equal(undo.disabled, false);
          undo.click();
          assert.equal(cmap.value, initial);
          assert.equal(undo.disabled, true);
          assert.equal(redo.disabled, false);
          redo.click();
          assert.equal(cmap.value, next);
        } finally {
          av.destroy();
        }
      });
    });

    it('registers one window keydown listener for history shortcuts and removes it on destroy', async () => {
      await withDom(async ({ window }) => {
        const added: unknown[] = [];
        const removed: unknown[] = [];
        const w = window as unknown as {
          addEventListener: (t: string, l: unknown, o?: unknown) => void;
          removeEventListener: (t: string, l: unknown, o?: unknown) => void;
        };
        const add = w.addEventListener.bind(window);
        const rem = w.removeEventListener.bind(window);
        w.addEventListener = (t, l, o) => {
          if (t === 'keydown') added.push(l);
          add(t, l, o);
        };
        w.removeEventListener = (t, l, o) => {
          if (t === 'keydown') removed.push(l);
          rem(t, l, o);
        };
        const av = new AnalysisView({ onSelectSightline: () => {} });
        assert.ok(added.length >= 1);
        av.destroy();
        for (const l of added) assert.ok(removed.includes(l), 'every keydown listener added must be removed on destroy');
      });
    });

    it('keeps the stale loading canvas interactive and styles the toolbar groups (stylesheet)', () => {
      // happy-dom does not apply CSS files, so these remain stylesheet assertions.
      const css = readUiFile('styles/analysis-view.css');
      assert.match(css, /\.analysis-panel\.is-stale-loading\s*>\s*\.analysis-canvas\s*\{[\s\S]*?pointer-events:\s*auto;/);
      assert.match(css, /\.analysis-phase-style-group\s*\{/);
      assert.match(css, /\.analysis-history-group\s*\{/);
    });

    it('residual source checks for internals with no DOM surface', () => {
      const src = readUiFile('components/AnalysisView.ts');
      assert.match(src, /getColormap2DLut\(this\.phaseColormap,\s*this\.phaseColormapInverted,\s*256\)/);
      assert.match(src, /this\.phaseStyleScheduler\?\.cancel\(\)/);
      assert.match(src, /cgs-stale-surface/);
      assert.match(src, /inFlightTracker\.begin/);
      assert.match(src, /this\.clearAllLoadingJobs\(\)/);
      assert.match(src, /if \(modelChanged\)\s*\{\s*this\.syncMapPanel\(\);\s*this\.callbacks\.onCloudyModelChange\?\.\(this\.selectedCloudyModel\);\s*\}/);
      assert.match(src, /private syncHistoryAfterExternalChange\(\): void/);
      assert.match(src, /const decimals = Math\.max\(2,\s*Math\.min\(6,\s*Math\.ceil\(-Math\.log10\(span\)\) \+ 1\)\)/);
    });
  });
});
