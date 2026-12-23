import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  handleRovingTablistKeydown,
  resolveRovingTabIndex,
  syncRovingTablistState,
  type TabElementLike,
} from '../../lib/rovingTablist';
import {
  CAMERA_ORBIT_STEP_DEG,
  CAMERA_PAN_STEP_FRAC,
  CAMERA_ZOOM_IN_FACTOR,
  CAMERA_ZOOM_OUT_FACTOR,
  isEditableKeyboardTarget,
  resolveViewportCameraKeyStep,
} from '../Viewport3D';

const uiSrc = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');
const repoSrc = (rel: string) => readFileSync(resolve(process.cwd(), '..', rel), 'utf8');

interface MockTab extends TabElementLike {
  id: string;
  attrs: Map<string, string>;
  classes: Set<string>;
  focused: number;
  clicked: number;
}

function makeMockTab(id: string, opts?: { disabled?: boolean; hidden?: boolean }): MockTab {
  const attrs = new Map<string, string>();
  const classes = new Set<string>();
  const tab: MockTab = {
    id,
    attrs,
    classes,
    tabIndex: -1,
    disabled: opts?.disabled ?? false,
    hidden: opts?.hidden ?? false,
    focused: 0,
    clicked: 0,
    classList: {
      toggle(token: string, force?: boolean): boolean {
        const next = force === undefined ? !classes.has(token) : force;
        if (next) classes.add(token);
        else classes.delete(token);
        return next;
      },
    },
    setAttribute(name: string, value: string): void {
      attrs.set(name, value);
    },
    focus(): void {
      tab.focused += 1;
    },
    click(): void {
      tab.clicked += 1;
    },
  };
  return tab;
}

describe('WCAG 2.2 ARIA tablist roving tabindex', () => {
  it('resolves horizontal ArrowLeft/ArrowRight/Home/End wrap-around indices', () => {
    assert.equal(resolveRovingTabIndex(0, 6, 'ArrowRight'), 1);
    assert.equal(resolveRovingTabIndex(5, 6, 'ArrowRight'), 0);
    assert.equal(resolveRovingTabIndex(0, 6, 'ArrowLeft'), 5);
    assert.equal(resolveRovingTabIndex(3, 6, 'ArrowLeft'), 2);
    assert.equal(resolveRovingTabIndex(4, 6, 'Home'), 0);
    assert.equal(resolveRovingTabIndex(1, 6, 'End'), 5);
    assert.equal(resolveRovingTabIndex(1, 6, 'ArrowUp'), null);
    assert.equal(resolveRovingTabIndex(0, 0, 'ArrowRight'), null);
  });

  it('synchronizes aria-selected, active class, and roving tabindex across tabs', () => {
    const tabs = ['radial-phase', 'fc-ion', 'los', 'azimuthal', 'profiles', 'map'].map((id) =>
      makeMockTab(id),
    );
    syncRovingTablistState(tabs, (t) => t.id === 'los');

    for (const tab of tabs) {
      const expected = tab.id === 'los';
      assert.equal(tab.classes.has('active'), expected);
      assert.equal(tab.attrs.get('aria-selected'), String(expected));
      assert.equal(tab.tabIndex, expected ? 0 : -1);
      assert.equal(tab.attrs.get('tabindex'), expected ? '0' : '-1');
    }
  });

  it('moves focus and activates the target tab on Arrow/Home/End while ignoring modified keys', () => {
    const tabs = ['spectra', 'detectability', 'analysis'].map((id) => makeMockTab(id));
    syncRovingTablistState(tabs, (t) => t.id === 'spectra');

    let prevented = 0;
    let stopped = 0;
    const mkEv = (key: string, mods?: { altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean }) => ({
      key,
      ...mods,
      preventDefault: () => {
        prevented += 1;
      },
      stopPropagation: () => {
        stopped += 1;
      },
    });

    // Alt+ArrowRight must be ignored so workspace shortcuts still work
    assert.equal(handleRovingTablistKeydown(tabs, tabs[0], mkEv('ArrowRight', { altKey: true })), null);
    assert.equal(prevented, 0);

    // ArrowRight moves spectra -> detectability
    assert.equal(handleRovingTablistKeydown(tabs, tabs[0], mkEv('ArrowRight')), 1);
    assert.equal(prevented, 1);
    assert.equal(stopped, 1);
    assert.equal(tabs[1].focused, 1);
    assert.equal(tabs[1].clicked, 1);
    assert.equal(tabs[1].tabIndex, 0);
    assert.equal(tabs[0].tabIndex, -1);

    // End jumps to analysis
    assert.equal(handleRovingTablistKeydown(tabs, tabs[1], mkEv('End')), 2);
    assert.equal(tabs[2].attrs.get('aria-selected'), 'true');
    assert.equal(tabs[2].tabIndex, 0);

    // Home jumps back to spectra
    assert.equal(handleRovingTablistKeydown(tabs, tabs[2], mkEv('Home')), 0);
    assert.equal(tabs[0].attrs.get('aria-selected'), 'true');
    assert.equal(tabs[0].tabIndex, 0);
  });

  it('wires role=tablist, role=tab, aria-selected, and roving tabindex in AnalysisView and SpectraPane', () => {
    const analysisSrc = uiSrc('components/AnalysisView.ts');
    assert.ok(analysisSrc.includes('role="tablist" aria-label="Analysis diagnostic mode"'));
    assert.ok(analysisSrc.includes('role="tab"'));
    assert.ok(analysisSrc.includes('bindRovingTablist('));
    assert.ok(analysisSrc.includes('syncRovingTablistState('));

    const spectraSrc = uiSrc('components/SpectraPane.ts');
    assert.ok(spectraSrc.includes('role="tablist" aria-label="Spectra view mode"'));
    assert.ok(spectraSrc.includes('role="tablist" aria-label="Spectra layout mode"'));
    assert.ok(spectraSrc.includes('bindRovingTablist('));
    assert.ok(spectraSrc.includes('syncRovingTablistState('));
  });
});

describe('WCAG 2.2 SC 2.4.11 Focus Not Obscured sticky-table scroll margins', () => {
  it('defines scroll-padding-top and scroll-margin-top for all 8 sticky-header tables in modal-table-scroll-margins.css + studio.css', () => {
    const css = `${uiSrc('styles/studio.css')}\n${uiSrc('styles/modal-table-scroll-margins.css')}`;
    const wrappers = [
      '.tng-table-wrap',
      '.ja-table-scroll',
      '.dmh-table-scroll',
      '.sub-table-scroll',
      '.uimp-table-wrap',
      '.mlps-table-scroll',
      '.gal-dyn-table-scroll',
      '.swind-table-scroll',
    ];
    for (const cls of wrappers) {
      assert.ok(css.includes(cls), `missing scroll wrapper ${cls}`);
    }
    const tables = [
      '.tng-results-table',
      '.ja-phot-table',
      '.dmh-score-table',
      '.sub-sat-table',
      '.uimp-table',
      '.mlps-table',
      '.gal-dyn-table',
      '.swind-table',
    ];
    for (const tbl of tables) {
      assert.ok(css.includes(tbl), `missing sticky table ${tbl}`);
    }
    assert.ok(css.includes('scroll-padding-top: 36px;'));
    assert.ok(css.includes('scroll-margin-top: 36px;'));
    assert.ok(css.includes('.viewport-root.local3d-viewport-root:focus-visible'));
  });
});

describe('WCAG 2.2 SC 2.5.7 non-drag 3D keyboard camera controls', () => {
  it('maps Arrow keys to orbit, Shift+Arrow to pan, and +/- to zoom while ignoring modifiers', () => {
    assert.deepEqual(resolveViewportCameraKeyStep({ key: 'ArrowLeft' }), {
      kind: 'orbit',
      dAzimuthDeg: -CAMERA_ORBIT_STEP_DEG,
      dElevationDeg: 0,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: 'ArrowRight' }), {
      kind: 'orbit',
      dAzimuthDeg: CAMERA_ORBIT_STEP_DEG,
      dElevationDeg: 0,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: 'ArrowUp' }), {
      kind: 'orbit',
      dAzimuthDeg: 0,
      dElevationDeg: CAMERA_ORBIT_STEP_DEG,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: 'ArrowDown' }), {
      kind: 'orbit',
      dAzimuthDeg: 0,
      dElevationDeg: -CAMERA_ORBIT_STEP_DEG,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: 'ArrowLeft', shiftKey: true }), {
      kind: 'pan',
      dx: -CAMERA_PAN_STEP_FRAC,
      dy: 0,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: 'ArrowUp', shiftKey: true }), {
      kind: 'pan',
      dx: 0,
      dy: CAMERA_PAN_STEP_FRAC,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: '+' }), {
      kind: 'zoom',
      factor: CAMERA_ZOOM_IN_FACTOR,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: '=' }), {
      kind: 'zoom',
      factor: CAMERA_ZOOM_IN_FACTOR,
    });
    assert.deepEqual(resolveViewportCameraKeyStep({ key: '-' }), {
      kind: 'zoom',
      factor: CAMERA_ZOOM_OUT_FACTOR,
    });
    assert.equal(resolveViewportCameraKeyStep({ key: 'ArrowLeft', altKey: true }), null);
    assert.equal(resolveViewportCameraKeyStep({ key: '+', ctrlKey: true }), null);
    assert.equal(resolveViewportCameraKeyStep({ key: '-', metaKey: true }), null);
  });

  it('guards against typing inside inputs, textareas, selects, and contentEditable elements', () => {
    assert.equal(isEditableKeyboardTarget({ tagName: 'INPUT' } as unknown as EventTarget), true);
    assert.equal(isEditableKeyboardTarget({ tagName: 'textarea' } as unknown as EventTarget), true);
    assert.equal(isEditableKeyboardTarget({ tagName: 'SELECT' } as unknown as EventTarget), true);
    assert.equal(
      isEditableKeyboardTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget),
      true,
    );
    assert.equal(isEditableKeyboardTarget({ tagName: 'DIV' } as unknown as EventTarget), false);
    assert.equal(isEditableKeyboardTarget(null), false);
  });

  it('wires cgs:camera-step bridge in Viewport3D.ts and portals/unified3d/index.html', () => {
    const vpSrc = uiSrc('components/Viewport3D.ts');
    assert.ok(vpSrc.includes("type: 'cgs:camera-step'"));
    assert.ok(vpSrc.includes('this.el.tabIndex = 0;'));
    assert.ok(!/[\u00b7\u2022]/.test(vpSrc));

    const u3dSrc = repoSrc('portals/unified3d/index.html');
    assert.ok(u3dSrc.includes('msg.type === "cgs:camera-step"'));
    assert.ok(u3dSrc.includes('function applyCameraStep(step)'));
    assert.ok(!/[\u00b7\u2022]/.test(u3dSrc));
  });
});

describe('WCAG 2.2 SC 2.5.8 target size and global prefers-reduced-motion (Issue #424)', () => {
  it('enforces >= 24px target height and >= 11px font-size in Spectra compact toolbar rules', () => {
    const css = uiSrc('styles/studio.css') + '\n' + uiSrc('styles/spectra-observatory.css');
    assert.ok(!/\.sightline-scrubber\s+button\s*\{[^}]*height:\s*16px/s.test(css));
    assert.ok(!/\.spectra-row-context\s+\.segmented-btn[\s\S]{0,120}height:\s*17px/.test(css));
    assert.ok(!/\.spectra-toolbar\s+\.toggle-chip\s*\{[^}]*font-size:\s*9px/s.test(css));
    assert.ok(/\.sightline-scrubber\s+button\s*\{[^}]*min-height:\s*24px/s.test(css));
    assert.ok(/\.spectra-row-context\s+\.segmented-btn\s*\{[^}]*min-height:\s*24px/s.test(css));
    assert.ok(!/\.uimp-req-tag\s*\{[^}]*font-size:\s*9px/s.test(css));

    const spectraSrc = uiSrc('components/SpectraPane.ts');
    assert.ok(!/\.spectra-root\s+\.sightline-scrubber\s+button\s*\{[^}]*min-width:\s*16px/s.test(spectraSrc));
    assert.ok(!/\.spectra-compare-mode-btn\s*\{[^}]*height:\s*18px/s.test(spectraSrc));
  });

  it('applies global prefers-reduced-motion: reduce rules in studio.css, TopHeader.ts, and MacroRecorderModal.ts', () => {
    const css = uiSrc('styles/studio.css');
    assert.ok(
      /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{\s*\*,\s*\*::before,\s*\*::after\s*\{[^}]*animation-duration:\s*0\.01ms\s*!important;[^}]*animation-iteration-count:\s*1\s*!important;[^}]*transition-duration:\s*0\.01ms\s*!important;/s.test(
        css,
      ),
      'studio.css must globally clamp animation/transition durations under prefers-reduced-motion: reduce',
    );
    assert.ok(css.includes('.tng-progress-fill,'));

    const topHeaderSrc = uiSrc('components/TopHeader.ts');
    assert.ok(topHeaderSrc.includes('@media (prefers-reduced-motion: reduce)'));
    assert.ok(topHeaderSrc.includes('.header-macro-pill.is-recording .header-macro-dot'));

    const macroSrc = uiSrc('components/MacroRecorderModal.ts');
    assert.ok(macroSrc.includes('@media (prefers-reduced-motion: reduce)'));
  });
});

describe('3D Controls drawer WAI-ARIA tablist/tabpanel & narrow-viewport preset pill clearance (PR #503)', () => {
  it('keeps .cgs-cam-preset-pill at top: 374px on viewports <= 1180px so it clears #v3d-left-rail', () => {
    const css = uiSrc('styles/studio.css');
    const narrowBlockMatch = css.match(
      /@media\s*\(max-width:\s*1180px\)\s*\{[\s\S]*?\.viewport-root\s+\.cgs-cam-preset-pill\s*\{([^}]*)\}/,
    );
    assert.ok(narrowBlockMatch, 'expected @media (max-width: 1180px) rule for .viewport-root .cgs-cam-preset-pill');
    const decls = narrowBlockMatch[1];
    assert.ok(
      /top:\s*374px\s*;/.test(decls),
      `expected top: 374px in <=1180px media query, got: ${decls.trim()}`,
    );
    assert.ok(!/top:\s*246px\s*;/.test(decls), 'stale top: 246px override must not be present');
  });

  it('wires id, aria-controls, roving tabindex, and tabpanel aria-labelledby on 3D drawer tabs', () => {
    const u3dSrc = repoSrc('portals/unified3d/index.html');

    for (const tab of ['field', 'render', 'overlays', 'camera', 'rays'] as const) {
      const expectedSelected = tab === 'field' ? 'true' : 'false';
      const expectedTabindex = tab === 'field' ? '0' : '-1';
      const re = new RegExp(
        `<button[^>]*id="v3d-tab-${tab}"[^>]*role="tab"[^>]*aria-selected="${expectedSelected}"[^>]*aria-controls="v3d-controls-scroll"[^>]*tabindex="${expectedTabindex}"[^>]*data-drawer-tab-btn="${tab}"`,
      );
      assert.ok(re.test(u3dSrc), `missing complete WAI-ARIA tab attributes on v3d-tab-${tab}`);
    }

    assert.ok(
      /<div[^>]*id="v3d-controls-scroll"[^>]*role="tabpanel"[^>]*aria-labelledby="v3d-tab-field"/.test(
        u3dSrc,
      ),
      '#v3d-controls-scroll must declare role="tabpanel" and initial aria-labelledby="v3d-tab-field"',
    );

    const setDrawerTabMatch = u3dSrc.match(/function setDrawerTab\([\s\S]*?\n\}/);
    assert.ok(setDrawerTabMatch, 'expected setDrawerTab function in portals/unified3d/index.html');
    const fnBody = setDrawerTabMatch[0];
    assert.ok(
      fnBody.includes('btn.setAttribute("tabindex", isAct ? "0" : "-1")'),
      'setDrawerTab must update roving tabindex on each .drawer-tab-btn',
    );
    assert.ok(
      fnBody.includes('drawerScrollEl.setAttribute("aria-labelledby", `v3d-tab-${next}`)'),
      'setDrawerTab must sync aria-labelledby on #v3d-controls-scroll',
    );
  });
});

describe('WCAG 2.2 AA modal focus trap expansion, responsive header breadcrumb & SpectraPane data-tip', () => {
  it('expands getOpenModalBackdrops() to visible [role="dialog"][aria-modal="true"] and observes aria-hidden', () => {
    const mainSrc = uiSrc('main.ts');
    assert.ok(
      mainSrc.includes("const OPEN_MODAL_DIALOG_SELECTOR = '[role=\"dialog\"][aria-modal=\"true\"]';"),
      'main.ts must define OPEN_MODAL_DIALOG_SELECTOR for role=dialog aria-modal=true modals',
    );
    assert.ok(
      mainSrc.includes('open.some((backdrop) => backdrop.contains(dialog))'),
      'getOpenModalBackdrops() must deduplicate dialogs nested inside open backdrops',
    );
    assert.ok(
      mainSrc.includes("el.getAttribute('aria-hidden') === 'true' || el.closest('[aria-hidden=\"true\"]')"),
      'isElementVisible() must exclude aria-hidden="true" dialogs',
    );
    assert.ok(
      mainSrc.includes("attributeFilter: ['class', 'hidden', 'style', 'aria-hidden']"),
      'MutationObserver must observe aria-hidden mutations for modals like ArchiveCollectorModal',
    );
  });

  it('keeps .header-breadcrumb auto-sized at <=1180px and keeps .crumb-kbd visible at <=720px', () => {
    const css = uiSrc('styles/studio.css');
    const narrowBreadcrumb = css.match(
      /\/\* Compact MacBook Air[\s\S]*?@media\s*\(max-width:\s*1180px\)\s*\{[\s\S]*?\.header-breadcrumb\s*\{([^}]*)\}/,
    );
    assert.ok(narrowBreadcrumb, 'expected <=1180px .header-breadcrumb rule');
    const decls = narrowBreadcrumb[1];
    assert.ok(/width:\s*auto\s*;/.test(decls), `expected width: auto, got: ${decls}`);
    assert.ok(/max-width:\s*none\s*;/.test(decls), `expected max-width: none, got: ${decls}`);
    assert.ok(/flex:\s*0\s+0\s+auto\s*;/.test(decls), `expected flex: 0 0 auto, got: ${decls}`);
    assert.ok(/padding:\s*0\s+4px\s*;/.test(decls), `expected padding: 0 4px, got: ${decls}`);

    const compactSection = css.slice(css.indexOf('/* Compact MacBook Air'));
    const mobileBlock = compactSection.match(/@media\s*\(max-width:\s*720px\)\s*\{([\s\S]*?)\.status-bar/);
    assert.ok(mobileBlock, 'expected <=720px media query block');
    assert.equal(
      mobileBlock[1].includes('.crumb-kbd'),
      false,
      '.crumb-kbd must remain visible at <=720px so .header-breadcrumb never renders as an empty button',
    );
  });

  it('updates SpectraPane dynamic tooltips via setAttribute("data-tip", ...) instead of .title =', () => {
    const spectraSrc = uiSrc('components/SpectraPane.ts');
    assert.equal(spectraSrc.includes('this.comparePinBtn.title ='), false);
    assert.equal(spectraSrc.includes('this.compareClearBtn.title ='), false);
    assert.equal(spectraSrc.includes('this.copyLatexBtn.title ='), false);
    assert.ok(spectraSrc.includes("this.comparePinBtn.setAttribute(\n      'data-tip',"));
    assert.ok(spectraSrc.includes("this.compareClearBtn.setAttribute(\n        'data-tip',"));
    assert.ok(spectraSrc.includes("this.copyLatexBtn.setAttribute('data-tip', `Copy ${count}-ion LaTeX kinematics table`)"));
  });
});
