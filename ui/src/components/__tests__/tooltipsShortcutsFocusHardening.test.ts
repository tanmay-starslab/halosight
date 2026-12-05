import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { SHORTCUT_GROUPS } from '../ShortcutsModal';

const uiSrc = (rel: string): string => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const RAW_TITLE_ATTR_OR_PROP_RE = /(^|[^-])title=|\.title\s*=/m;

describe('Wave 56B: Tooltips, shortcuts, and focus-visible hardening', () => {
  it('guards Alt+Shift+1..4 behind isInput, editable-target, and modal-suppression checks', () => {
    const mainSrc = uiSrc('main.ts');
    const guardIdx = mainSrc.indexOf('const hasOpenOverlay = getOpenModalBackdrops().length > 0;');
    const editableGuardIdx = mainSrc.indexOf('isEditableShortcutTarget(e.target)', guardIdx);
    const altShiftIdx = mainSrc.indexOf('if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey)');
    const cgmOnlyIdx = mainSrc.indexOf('if (!isCgmWorkspace) {', guardIdx);

    assert.ok(guardIdx > 0, 'hasOpenOverlay guard should exist');
    assert.ok(
      editableGuardIdx > guardIdx && editableGuardIdx < altShiftIdx,
      'isEditableShortcutTarget(e.target) should guard before Alt+Shift+1..4',
    );
    assert.ok(
      altShiftIdx > guardIdx,
      'Alt+Shift+1..4 workspace switching must run after input and modal suppression guards',
    );
    assert.ok(
      altShiftIdx < cgmOnlyIdx,
      'Alt+Shift+1..4 workspace switching must remain available across non-CGM workspaces',
    );
  });

  it('guards SpectraPane Shift+C listener against open modals and hidden/inactive workspaces', () => {
    const spectraSrc = uiSrc('components/SpectraPane.ts');
    const shiftCIdx = spectraSrc.indexOf("(e.key === 'C' || e.key === 'c')");
    assert.ok(shiftCIdx > 0, 'Shift+C handler should exist in SpectraPane');
    const block = spectraSrc.slice(shiftCIdx, shiftCIdx + 1800);

    assert.ok(block.includes('.modal-backdrop.open'), 'Shift+C must check open modal backdrops');
    assert.ok(block.includes('[role="dialog"]'), 'Shift+C must check open dialog elements');
    assert.ok(
      block.includes("closest('[aria-hidden=\"true\"]')"),
      'Shift+C must ignore dialogs nested inside closed aria-hidden backdrops (e.g. ShortcutsModal)',
    );
    assert.ok(
      block.includes('getClientRects().length > 0'),
      'Shift+C must verify element visibility via getClientRects() before toggling controls bar',
    );
    assert.ok(
      block.includes('!inEditable && !modalOpen && isVisible'),
      'Shift+C must require non-editable target, no open modal, and visible pane',
    );
  });

  it('aligns ShortcutsModal SHORTCUT_GROUPS with WorkspaceBar and main.ts bindings', () => {
    const byGroup = new Map(SHORTCUT_GROUPS.map((g) => [g.id, g]));
    const allKeys = SHORTCUT_GROUPS.flatMap((g) => g.items.flatMap((item) => item.keys));

    const navKeys = byGroup.get('navigation')?.items.flatMap((i) => i.keys) ?? [];
    assert.ok(navKeys.includes('Alt+Shift+1..4'), 'Navigation group must list Alt+Shift+1..4');

    const cameraKeys = byGroup.get('camera')?.items.flatMap((i) => i.keys) ?? [];
    assert.ok(cameraKeys.includes('Space'), 'Camera group must list Space (Cast Ray)');

    const spectraKeys = byGroup.get('spectra')?.items.flatMap((i) => i.keys) ?? [];
    assert.ok(spectraKeys.includes('Shift+C'), 'Spectra group must list Shift+C');
    assert.ok(spectraKeys.includes('Shift+B'), 'Spectra group must list Shift+B');

    const studioItems = byGroup.get('studio')?.items ?? [];
    const figureExport = studioItems.find((i) => i.keys.includes('E') && i.keys.includes('Mod+Shift+E'));
    const sessionExport = studioItems.find((i) => i.keys.includes('Mod+S'));
    assert.ok(figureExport, 'Studio group must align E / Mod+Shift+E for Figure Export');
    assert.ok(sessionExport, 'Studio group must include Mod+S for Session Export');
    assert.ok(
      !studioItems.some((i) => i.description === 'Export Studio & Session'),
      'Stale combined "Export Studio & Session" description should be split',
    );

    for (const requiredKey of ['Mod+Z', 'Mod+Shift+Z', 'Mod+Shift+L', 'Mod+Shift+J', 'Ctrl+`']) {
      assert.ok(allKeys.includes(requiredKey), `SHORTCUT_GROUPS must include ${requiredKey}`);
    }
  });

  it('excludes Shift from global ArrowLeft/ArrowRight sightline stepping so text selection works', () => {
    const mainSrc = uiSrc('main.ts');
    assert.ok(
      mainSrc.includes("noModifiers && !e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')"),
      'ArrowLeft/ArrowRight handler must exclude Shift key',
    );
  });

  it('preserves :focus-visible outlines on Scaling Explorer and Universal Importer inputs in their extracted stylesheets', () => {
    const seCss = uiSrc('styles/scaling-explorer-modal.css');
    const uimpCss = uiSrc('styles/universal-importer-modal.css');
    assert.ok(
      seCss.includes('.se-axis-select:focus:not(:focus-visible) {\n  outline: none;\n}'),
      '.se-axis-select must only suppress outline for :focus:not(:focus-visible)',
    );
    assert.ok(
      seCss.includes('.se-axis-select:focus-visible {\n  outline: 2px solid var(--focus-ring);'),
      '.se-axis-select must restore :focus-visible outline',
    );
    assert.ok(
      uimpCss.includes(
        '.uimp-select:focus:not(:focus-visible),\n.uimp-num-input:focus:not(:focus-visible) {\n  outline: none;\n}',
      ),
      '.uimp-select and .uimp-num-input must only suppress outline for :focus:not(:focus-visible)',
    );
    assert.ok(
      uimpCss.includes(
        '.uimp-select:focus-visible,\n.uimp-num-input:focus-visible {\n  outline: 2px solid var(--focus-ring);',
      ),
      '.uimp-select and .uimp-num-input must restore :focus-visible outline',
    );
  });

  it('preserves :focus-visible outlines on ProjectBundleModal inputs and textareas', () => {
    const pbCss = uiSrc('styles/project-bundle-modal.css');
    assert.ok(
      pbCss.includes('.pb-input:focus:not(:focus-visible),\n.pb-textarea:focus:not(:focus-visible)'),
      'ProjectBundleModal must scope outline: none to :focus:not(:focus-visible)',
    );
    assert.ok(
      pbCss.includes('.pb-input:focus-visible,\n.pb-textarea:focus-visible'),
      'ProjectBundleModal must define :focus-visible ring for inputs and textareas',
    );
    assert.ok(
      pbCss.includes('outline: 2px solid var(--focus-ring);'),
      'ProjectBundleModal :focus-visible must restore 2px var(--focus-ring)',
    );
  });

  it('migrates persistent workspace chrome controls away from raw native title attributes', () => {
    for (const file of [
      'components/StatusBar.ts',
      'components/TopHeader.ts',
      'components/FitsWorkspace.ts',
      'components/Observatory2DInspector.ts',
    ]) {
      const src = uiSrc(file);
      assert.equal(
        RAW_TITLE_ATTR_OR_PROP_RE.test(src),
        false,
        `${file} must not use raw native title= or .title = assignments`,
      );
    }

    const obs2dSrc = uiSrc('components/Observatory2DInspector.ts');
    assert.ok(
      obs2dSrc.includes('data-obs2d-freeze') && obs2dSrc.includes('data-tip-shortcut="F"'),
      'Observatory2DInspector Freeze button must declare explicit data-tip-shortcut="F"',
    );
  });

  it('migrates SpectraPane and AnalysisView toolbar controls to structured data-tip attributes', () => {
    for (const file of ['components/SpectraPane.ts', 'components/AnalysisView.ts']) {
      const src = uiSrc(file);
      assert.equal(
        RAW_TITLE_ATTR_OR_PROP_RE.test(src),
        false,
        `${file} must not use raw native title= or .title = assignments`,
      );
    }
  });
});
