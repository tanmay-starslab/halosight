import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  hasModalRelevantMutation,
  type MutationRecordLike,
} from '../mainLifecycleGuards';
import {
  handleRovingTablistKeydown,
  resolveRovingTabIndex,
  type TabElementLike,
} from '../rovingTablist';

const uiSrc = (...parts: string[]) => readFileSync(resolve(process.cwd(), 'src', ...parts), 'utf8');

function makeFakeTab(selected = false): TabElementLike & {
  focused: boolean;
  clicked: boolean;
  attrs: Record<string, string>;
  classes: Set<string>;
} {
  const classes = new Set<string>(selected ? ['active'] : []);
  const attrs: Record<string, string> = {
    'aria-selected': String(selected),
    tabindex: selected ? '0' : '-1',
  };
  return {
    focused: false,
    clicked: false,
    attrs,
    classes,
    tabIndex: selected ? 0 : -1,
    classList: {
      toggle(token: string, force?: boolean) {
        const next = force ?? !classes.has(token);
        if (next) classes.add(token);
        else classes.delete(token);
        return next;
      },
    },
    setAttribute(name: string, value: string) {
      attrs[name] = value;
    },
    focus() {
      this.focused = true;
    },
    click() {
      this.clicked = true;
    },
  };
}

describe('Wave-72B WCAG 2.2 AA accessibility, keyboard, layout & canvas math', () => {
  it('detects attribute mutations on custom toolkit modal backdrops containing [role="dialog"] while ignoring body/unrelated elements', () => {
    const MODAL_WATCH_SELECTOR =
      '.modal-backdrop, .vo-backdrop, .ion-zoom-backdrop, .palette-backdrop, .obs2d-ds9-overlay, [role="dialog"]';

    const customBackdrop = {
      nodeType: 1,
      tagName: 'DIV',
      isConnected: true,
      matches: () => false,
      contains: () => false,
      querySelector: (sel: string) => (sel === '[role="dialog"]' ? ({} as Element) : null),
    } as unknown as HTMLElement;

    const bodyEl = {
      nodeType: 1,
      tagName: 'BODY',
      isConnected: true,
      matches: () => false,
      contains: () => false,
      querySelector: () => ({} as Element),
    } as unknown as HTMLElement;

    const plainDiv = {
      nodeType: 1,
      tagName: 'DIV',
      isConnected: true,
      matches: () => false,
      contains: () => false,
      querySelector: () => null,
    } as unknown as HTMLElement;

    const backdropRecord: MutationRecordLike = {
      type: 'attributes',
      target: customBackdrop,
      addedNodes: [],
      removedNodes: [],
    };
    const bodyRecord: MutationRecordLike = {
      type: 'attributes',
      target: bodyEl,
      addedNodes: [],
      removedNodes: [],
    };
    const plainRecord: MutationRecordLike = {
      type: 'attributes',
      target: plainDiv,
      addedNodes: [],
      removedNodes: [],
    };

    assert.equal(hasModalRelevantMutation([backdropRecord], MODAL_WATCH_SELECTOR, []), true);
    assert.equal(hasModalRelevantMutation([bodyRecord], MODAL_WATCH_SELECTOR, []), false);
    assert.equal(hasModalRelevantMutation([plainRecord], MODAL_WATCH_SELECTOR, []), false);

    const mainTs = uiSrc('main.ts');
    assert.match(mainTs, /\.obs2d-ds9-overlay\.open/);
    assert.match(mainTs, /\.obs2d-ds9-overlay,\s*\[role="dialog"\]/);
    assert.match(mainTs, /installDelegatedRovingTablist\s*\(\)/);
  });

  it('supports horizontal and vertical WAI-ARIA roving tablists and respects defaultPrevented', () => {
    assert.equal(resolveRovingTabIndex(0, 3, 'ArrowRight', 'horizontal'), 1);
    assert.equal(resolveRovingTabIndex(0, 3, 'ArrowLeft', 'horizontal'), 2);
    assert.equal(resolveRovingTabIndex(0, 3, 'ArrowDown', 'vertical'), 1);
    assert.equal(resolveRovingTabIndex(0, 3, 'ArrowUp', 'vertical'), 2);
    assert.equal(resolveRovingTabIndex(2, 3, 'Home', 'vertical'), 0);
    assert.equal(resolveRovingTabIndex(0, 3, 'End', 'vertical'), 2);

    const tabs = [makeFakeTab(true), makeFakeTab(false), makeFakeTab(false)];
    let prevented = false;
    let stopped = false;
    const nextIdx = handleRovingTablistKeydown(
      tabs,
      tabs[0],
      {
        key: 'ArrowDown',
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
      },
      'vertical',
    );
    assert.equal(nextIdx, 1);
    assert.equal(prevented, true);
    assert.equal(stopped, true);
    assert.equal(tabs[1].focused, true);
    assert.equal(tabs[1].clicked, true);
    assert.equal(tabs[1].tabIndex, 0);
    assert.equal(tabs[0].tabIndex, -1);

    // Already-prevented event must not trigger double navigation
    const ignored = handleRovingTablistKeydown(
      tabs,
      tabs[1],
      {
        key: 'ArrowRight',
        defaultPrevented: true,
        preventDefault: () => {},
        stopPropagation: () => {},
      },
      'horizontal',
    );
    assert.equal(ignored, null);
  });

  it('uses deterministic LIFO consumeEscapeEvent and defaultPrevented guards across Escape listeners', () => {
    const modalEscapeFiles = [
      'ExportModal.ts',
      'LabsHubModal.ts',
      'ShortcutsModal.ts',
      'SpectrumExplainerModal.ts',
      'IonZoomModal.ts',
      'GalapyToolkitModal.ts',
      'LinetoolsToolkitModal.ts',
      'MsaexpToolkitModal.ts',
      'PianistpyToolkitModal.ts',
      'PyigmToolkitModal.ts',
      'RbcodesToolkitModal.ts',
      'ThorToolkitModal.ts',
      'VoigtfitToolkitModal.ts',
    ];
    const focusTrapSrc = uiSrc('lib', 'modalFocusTrap.ts');
    assert.match(focusTrapSrc, /consumeEscapeEvent/, 'ModalFocusTrap must call consumeEscapeEvent');
    assert.match(focusTrapSrc, /defaultPrevented/, 'ModalFocusTrap must guard against defaultPrevented');

    for (const file of modalEscapeFiles) {
      const src = uiSrc('components', file);
      if (/ModalFocusTrap[\s\S]*onEscape\s*:/.test(src)) continue;
      assert.match(src, /consumeEscapeEvent/, `${file} must import/call consumeEscapeEvent`);
      assert.match(src, /defaultPrevented/, `${file} must guard against defaultPrevented`);
    }

    const overlayGuardedFiles = [
      'AnalysisView.ts',
      'TopHeader.ts',
      'ObsOverlayPicker.ts',
      'TngApiTab.ts',
    ];
    for (const file of overlayGuardedFiles) {
      const src = uiSrc('components', file);
      assert.match(src, /consumeEscapeEvent/, `${file} must import/call consumeEscapeEvent`);
      assert.match(src, /hasOpenModalOverlay/, `${file} must check hasOpenModalOverlay`);
      assert.match(src, /defaultPrevented/, `${file} must guard against defaultPrevented`);
    }
  });

  it('wires bindRovingTablist in core studio dialogs', () => {
    for (const file of [
      'ExportModal.ts',
      'Hdf5Modal.ts',
      'ProjectBundleModal.ts',
      'VoInteropModal.ts',
      'RoiBundlePanel.ts',
    ]) {
      const src = uiSrc('components', file);
      assert.match(src, /bindRovingTablist\s*\(/, `${file} must wire bindRovingTablist`);
    }
  });

  it('provides accessible names for form controls in BayesianAbsorber and toolkit/science modals', () => {
    const baSrc = uiSrc('components', 'BayesianAbsorberModal.ts');
    assert.match(baSrc, /for="ba-cloudy-model"/);
    assert.match(baSrc, /id="ba-cloudy-model"/);
    assert.match(baSrc, /id="ba-prior-nh-lo"[^>]+aria-label=/);

    const pyigmSrc = uiSrc('components', 'PyigmToolkitModal.ts');
    assert.match(pyigmSrc, /id="pyigm-redshift"[^>]+aria-label=/);
    assert.match(pyigmSrc, /id="pyigm-dpl-beta2"[^>]+aria-label=/);

    const rcmSrc = uiSrc('components', 'RemoteComputeModal.ts');
    assert.match(rcmSrc, /id="rcm-cpus-num"[^>]+aria-label=/);
    assert.match(rcmSrc, /id="rcm-ram-num"[^>]+aria-label=/);
    assert.match(rcmSrc, /id="rcm-gpus-num"[^>]+aria-label=/);
  });

  it('enforces focus-visible on .ion-zoom-lsf-select and responsive narrow-viewport CSS', () => {
    const css = uiSrc('styles', 'studio.css');
    const ionZoomCss = uiSrc('styles', 'ion-zoom-modal.css');
    assert.match(ionZoomCss, /\.ion-zoom-lsf-select:focus-visible\s*\{/);
    assert.match(css, /@media\s*\(max-width:\s*900px\)/);
    assert.match(css, /@media\s*\(max-width:\s*820px\)[\s\S]*?\.split-workspace\s*\{\s*flex-direction:\s*column;/);

    // Codex P2: @media (max-width: 820px) .scale-rail { width: 48px; } must come after all base .scale-rail width rules
    const lastBaseRailIdx = Math.max(
      css.lastIndexOf('.scale-rail {\n    width: 238px;'),
      css.lastIndexOf('.scale-rail {\n  width: 296px;'),
    );
    const narrowMediaIdx = css.lastIndexOf('@media (max-width: 820px)');
    assert.ok(lastBaseRailIdx >= 0 && narrowMediaIdx > lastBaseRailIdx, '@media (max-width: 820px) must appear after base .scale-rail width declarations');

    // Codex P2: SplitPane switches drag/keyboard/ARIA orientation for vertical stacking at <=820px
    const splitSrc = uiSrc('components', 'SplitPane.ts');
    assert.match(splitSrc, /isVerticalStack\s*\(/);
    assert.match(splitSrc, /computeSplitDragRatio\(e\.clientY,\s*rect\.top,\s*rect\.height/);
    assert.match(splitSrc, /ArrowUp/);
    assert.match(splitSrc, /ArrowDown/);
    assert.match(splitSrc, /aria-orientation',\s*this\.isVerticalStack\(\)\s*\?\s*'horizontal'\s*:\s*'vertical'/);

    for (const file of ['MesaToolkitModal.ts', 'PhoebeToolkitModal.ts', 'VoigtfitToolkitModal.ts']) {
      const src = uiSrc('components', file);
      assert.match(src, /@media\s*\(max-width:\s*(?:900|960)px\)/, `${file} must collapse 2-col grid at <=900/960px`);
    }
  });

  it('uses drawMathText instead of raw underscore fillText across the 11 toolkit/science canvases', () => {
    const files = [
      'PyigmToolkitModal.ts',
      'GalaxToolkitModal.ts',
      'MesaToolkitModal.ts',
      'EnzoGrackleToolkitModal.ts',
      'EazySextractorToolkitModal.ts',
      'ArepoSublinkToolkitModal.ts',
      'GrbAfterglowModal.ts',
      'MsaexpToolkitModal.ts',
      'RamsesToolkitModal.ts',
      'RockstarToolkitModal.ts',
      'ThorToolkitModal.ts',
    ];
    for (const file of files) {
      const src = uiSrc('components', file);
      assert.match(src, /drawMathText\s*\(/, `${file} must render subscript math via drawMathText`);
    }
  });
});
