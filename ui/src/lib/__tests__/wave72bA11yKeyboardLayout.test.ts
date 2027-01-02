import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { withDom } from '../../test/domHarness';
import { GalapyToolkitModal } from '../../components/GalapyToolkitModal';
import { ExportModal } from '../../components/ExportModal';
import { Hdf5Modal } from '../../components/Hdf5Modal';
import { ProjectBundleModal } from '../../components/ProjectBundleModal';
import { RoiBundlePanel } from '../../components/RoiBundlePanel';
import { sanitizeProjectBundle } from '../projectBundle';
import { LabsHubModal } from '../../components/LabsHubModal';
import { LinetoolsToolkitModal } from '../../components/LinetoolsToolkitModal';
import { MsaexpToolkitModal } from '../../components/MsaexpToolkitModal';
import { PianistpyToolkitModal } from '../../components/PianistpyToolkitModal';
import { PyigmToolkitModal } from '../../components/PyigmToolkitModal';
import { RbcodesToolkitModal } from '../../components/RbcodesToolkitModal';
import { ShortcutsModal } from '../../components/ShortcutsModal';
import { SpectrumExplainerModal } from '../../components/SpectrumExplainerModal';
import { ThorToolkitModal } from '../../components/ThorToolkitModal';
import { VoInteropModal } from '../../components/VoInteropModal';
import { VoigtfitToolkitModal } from '../../components/VoigtfitToolkitModal';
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

const exportCtx = () => ({
  scale: 'CGM', objectId: 'o', galaxyLabel: 'g', suite: 'TNG50-1', bKpc: 45, rVirKpc: 215, redshift: 0.25, activeField: 'OVI', activeTab: 'spectra',
  theme: 'dark', rUV: 20000, snr: 30, azimuthDeg: 0, inclinationDeg: 0, capture3dDataUrl: async () => null, captureRightCanvases: () => [],
  serializeSession: () => ({ schemaVersion: 1 }), getCatalogRows: () => [],
});
const newExportModal = () => new ExportModal({ getContext: () => exportCtx() as never, onImportSession: () => {} });
const newProjectBundle = () => new ProjectBundleModal({ captureCurrentBundle: () => sanitizeProjectBundle({}).bundle, applyProjectBundle: () => {}, onCopyText: async () => true });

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

    // Source-level on purpose: main.ts bootstrap wiring needs the whole app shell; real behaviour covered by the e2e_a11y_smoke.py Playwright job.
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

  it('Escape closes each modal once, consumes the event, and ignores an already-handled (defaultPrevented) Escape', async () => {
    const cases: Array<[string, () => { open(): void; isOpen: boolean | (() => boolean); el?: HTMLElement }]> = [
      ['LabsHubModal', () => new LabsHubModal({}) as never],
      ['ExportModal', () => newExportModal() as never],
      ['ShortcutsModal', () => new ShortcutsModal() as never],
      ['SpectrumExplainerModal', () => new SpectrumExplainerModal() as never],
      ['GalapyToolkitModal', () => new GalapyToolkitModal() as never],
      ['LinetoolsToolkitModal', () => new LinetoolsToolkitModal() as never],
      ['MsaexpToolkitModal', () => new MsaexpToolkitModal() as never],
      ['PianistpyToolkitModal', () => new PianistpyToolkitModal() as never],
      ['PyigmToolkitModal', () => new PyigmToolkitModal() as never],
      ['RbcodesToolkitModal', () => new RbcodesToolkitModal() as never],
      ['ThorToolkitModal', () => new ThorToolkitModal() as never],
      ['VoigtfitToolkitModal', () => new VoigtfitToolkitModal() as never],
    ];
    for (const [name, create] of cases) {
      await withDom(async ({ document, window }) => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
        try {
          const m = create();
          if (m.el && !m.el.isConnected) document.body.appendChild(m.el);
          const isOpen = () => (typeof m.isOpen === 'function' ? m.isOpen() : m.isOpen);
          m.open();
          await new Promise((r) => setTimeout(r, 30));
          assert.equal(isOpen(), true, `${name} opens`);
          const press = (prevented: boolean) => {
            const ev = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
            if (prevented) ev.preventDefault();
            (document.activeElement ?? document.body).dispatchEvent(ev as unknown as Event);
            return ev;
          };
          press(true);
          await new Promise((r) => setTimeout(r, 10));
          assert.equal(isOpen(), true, `${name} must ignore a defaultPrevented Escape`);
          const ev = press(false);
          await new Promise((r) => setTimeout(r, 10));
          assert.equal(isOpen(), false, `${name} closes on Escape`);
          assert.equal(ev.defaultPrevented, true, `${name} must consume the Escape it handled`);
        } finally {
          globalThis.fetch = realFetch;
        }
      });
    }
  });

  it('wires consumeEscapeEvent and overlay guards in the modals and overlays not mounted above', () => {
    // Source-level on purpose: IonZoomModal needs a rendered spectrum context and the other four are app-shell overlays; ExportModal's Escape is mounted above. Real behaviour covered by the e2e_smoke_qa.py and e2e_a11y_smoke.py Playwright jobs.
    const src = uiSrc('components', 'IonZoomModal.ts');
    assert.match(src, /consumeEscapeEvent/, 'IonZoomModal.ts must import/call consumeEscapeEvent');
    assert.match(src, /defaultPrevented/, 'IonZoomModal.ts must guard against defaultPrevented');
    for (const file of ['AnalysisView.ts', 'TopHeader.ts', 'ObsOverlayPicker.ts', 'TngApiTab.ts']) {
      const src = uiSrc('components', file);
      assert.match(src, /consumeEscapeEvent/, `${file} must import/call consumeEscapeEvent`);
      assert.match(src, /hasOpenModalOverlay/, `${file} must check hasOpenModalOverlay`);
      assert.match(src, /defaultPrevented/, `${file} must guard against defaultPrevented`);
    }
  });

  it('arrow, Home and End keys move through the tabs of the Export, Project Bundle, ROI, Hdf5 and VO Interop dialogs', async () => {
    const cases: Array<[string, () => { open(): void; el: HTMLElement }]> = [
      ['ExportModal', () => newExportModal() as never],
      ['ProjectBundleModal', () => newProjectBundle() as never],
      ['RoiBundlePanel', () => new RoiBundlePanel() as never],
      ['Hdf5Modal', () => new Hdf5Modal() as never],
      ['VoInteropModal', () => new VoInteropModal({ getContext: (() => ({ serializeSession: () => ({}), getActiveSpectra: () => [] })) as never, onImportSession: () => {} }) as never],
    ];
    for (const [name, create] of cases) {
      await withDom(async ({ document, window }) => {
        const realFetch = globalThis.fetch;
        globalThis.fetch = (async () => new Response('{}', { status: 404 })) as typeof fetch;
        try {
          const m = create();
          if (!m.el.isConnected) document.body.appendChild(m.el);
          m.open();
          await new Promise((r) => setTimeout(r, 30));
          const tabs = Array.from(m.el.querySelector('[role="tablist"]')!.querySelectorAll<HTMLElement>('[role="tab"]'));
          assert.ok(tabs.length >= 3, `${name} renders its tabs`);
          tabs[0].focus();
          const key = (k: string) =>
            document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event);
          key('ArrowRight');
          assert.ok(document.activeElement === tabs[1], `${name}: ArrowRight focuses the next tab`);
          assert.equal(tabs[1].getAttribute('aria-selected'), 'true', `${name}: ArrowRight selects it`);
          key('End');
          assert.ok(document.activeElement === tabs[tabs.length - 1], `${name}: End focuses the last tab`);
          key('Home');
          assert.ok(document.activeElement === tabs[0], `${name}: Home focuses the first tab`);
        } finally {
          globalThis.fetch = realFetch;
        }
      });
    }
  });

  it('enforces focus-visible on .ion-zoom-lsf-select and responsive narrow-viewport CSS', () => {
    // Source-level on purpose: @media rules, rule order and :focus-visible need real layout that happy-dom cannot do; real behaviour covered by the e2e_hud_layout.py and e2e_a11y_smoke.py Playwright jobs.
    const css = uiSrc('styles', 'studio.css');
    const ionZoomCss = uiSrc('styles', 'ion-zoom-modal.css');
    assert.match(ionZoomCss, /\.ion-zoom-lsf-select:focus-visible\s*\{/);
    assert.match(css, /@media\s*\(max-width:\s*900px\)/);
    assert.match(css, /@media\s*\(max-width:\s*820px\)[\s\S]*?\.split-workspace\s*\{\s*flex-direction:\s*column;/);

    // Codex P2: @media (max-width: 820px) .scale-rail { width: 48px; } must come after all base .scale-rail width rules
    const lastBaseRailIdx = Math.max(
      css.lastIndexOf('.scale-rail {\n    width: var(--cgs-rail-w, 238px);'),
      css.lastIndexOf('.scale-rail {\n  position: relative;\n  width: var(--cgs-rail-w, 296px);'),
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
    // Source-level on purpose: canvas text is not observable in happy-dom (no-op 2D context); real behaviour covered by the e2e_smoke_qa.py Playwright job (renders the canvases, no text check).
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
