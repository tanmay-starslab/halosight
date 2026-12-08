/**
 * Pro-Studio Shortcut & Quick-Action Discovery (Wave 167B):
 * Verifies all 4 Pro-Studio workspaces (2D Maps, 3D Viewport, Spectra Pane,
 * Analysis Workspace) are documented in ShortcutsModal (`SHORTCUT_GROUPS`),
 * mirrored in HelpModal (`renderHelpShortcutsHtml`), and searchable/executable
 * in CommandPalette (`Mod+K`) with zero broken actions.
 */
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import {
  ANALYSIS_PANE_SHORTCUT_SCOPE,
  CGM_SHORTCUT_SCOPE,
  IN_3D_VIEW_SCOPE,
  MAPS_2D_SHORTCUT_SCOPE,
  SHORTCUT_GROUPS,
  SPECTRA_PANE_SHORTCUT_SCOPE,
  shortcutScope,
} from '../components/ShortcutsModal';
import { renderHelpShortcutsHtml } from '../components/HelpModal';
import {
  installFakeDom,
  renderedResults,
  type FakeElement,
} from '../components/__tests__/paletteFakeDom';

installFakeDom();

type Palette = import('../components/CommandPalette').CommandPalette;
type Actions = import('../components/CommandPalette').CommandPaletteActions;

let mod: {
  palette: typeof import('../components/CommandPalette');
  store: typeof import('../state/store').store;
  workspaceRouter: typeof import('../state/workspaceRouter').workspaceRouter;
};

before(async () => {
  const catalog = await import('../data/catalog');
  await catalog.ensureFullCatalogLoaded();
  mod = {
    palette: await import('../components/CommandPalette'),
    store: (await import('../state/store')).store,
    workspaceRouter: (await import('../state/workspaceRouter')).workspaceRouter,
  };
});

const activePalettes: Palette[] = [];

function openPalette(actions: Actions = {}) {
  for (const old of activePalettes.splice(0)) old.dispose();
  mod.store.patch({ paletteOpen: false, uiMode: 'research' });
  const p = new mod.palette.CommandPalette(() => {}, actions);
  activePalettes.push(p);
  mod.store.patch({ paletteOpen: true });
  const el = p.el as unknown as FakeElement;
  const input = el.querySelector('.palette-input');
  const results = el.querySelector('[data-slot="results"]');
  return {
    p,
    search(q: string) {
      input.value = q;
      input.dispatch('input');
      return renderedResults(results);
    },
    clickRow(title: string) {
      const { titles } = renderedResults(results);
      const idx = titles.indexOf(title);
      assert.ok(idx >= 0, `Expected CommandPalette row "${title}" to be rendered`);
      const rows = results.querySelectorAll('.palette-row');
      assert.ok(rows[idx], `Expected DOM row at index ${idx} for "${title}"`);
      rows[idx].dispatch('click');
    },
  };
}

describe('Pro-Studio Shortcut Registry (ShortcutsModal & HelpModal)', () => {
  it('includes all 4 Pro-Studio workspace shortcut groups with accurate scopes', () => {
    const byId = new Map(SHORTCUT_GROUPS.map((g) => [g.id, g]));

    // 1. 2D Maps
    const maps2d = byId.get('maps2d');
    assert.ok(maps2d, 'SHORTCUT_GROUPS must include maps2d group');
    assert.equal(maps2d.scope, MAPS_2D_SHORTCUT_SCOPE);
    const mapsDescs = maps2d.items.map((i) => i.description);
    assert.ok(mapsDescs.some((d) => /Aperture Undo/i.test(d)));
    assert.ok(mapsDescs.some((d) => /Aperture Redo/i.test(d)));
    assert.ok(mapsDescs.some((d) => /Clear \/ Delete Active Aperture/i.test(d)));
    assert.ok(mapsDescs.some((d) => /Colormap Invert/i.test(d)));
    assert.ok(mapsDescs.some((d) => /vmin \/ vmax/i.test(d)));
    assert.ok(mapsDescs.some((d) => /Right Rail Collapse/i.test(d)));
    const mapsKeys = maps2d.items.flatMap((i) => i.keys);
    assert.ok(mapsKeys.includes('Mod+Z'));
    assert.ok(mapsKeys.includes('Mod+Shift+Z'));
    assert.ok(mapsKeys.includes('Delete'));
    assert.ok(mapsKeys.includes('Backspace'));

    // 2. 3D Viewport
    const camera = byId.get('camera');
    assert.ok(camera, 'SHORTCUT_GROUPS must include camera group');
    assert.equal(camera.scope, CGM_SHORTCUT_SCOPE);
    const camUndo = camera.items.find((i) => /Camera Undo/i.test(i.description));
    const camRedo = camera.items.find((i) => /Camera Redo/i.test(i.description));
    const canonical = camera.items.find((i) => /Canonical 3D Views/i.test(i.description));
    assert.ok(camUndo && camUndo.keys.includes('Mod+Z') && shortcutScope(camera, camUndo) === IN_3D_VIEW_SCOPE);
    assert.ok(
      camRedo &&
        camRedo.keys.includes('Mod+Shift+Z') &&
        camRedo.keys.includes('Mod+Y') &&
        shortcutScope(camera, camRedo) === IN_3D_VIEW_SCOPE,
    );
    assert.ok(canonical && ['1', '2', '3', '0'].every((k) => canonical.keys.includes(k)));

    // 3. Spectra Pane
    const spectra = byId.get('spectra');
    assert.ok(spectra, 'SHORTCUT_GROUPS must include spectra group');
    const specUndo = spectra.items.find((i) => /Spectrum Zoom \/ Pan Undo/i.test(i.description));
    const specRedo = spectra.items.find((i) => /Spectrum Zoom \/ Pan Redo/i.test(i.description));
    const specReset = spectra.items.find((i) => /Reset Spectrum Zoom/i.test(i.description));
    const specWheel = spectra.items.find((i) => /Wheel Zoom-to-Cursor/i.test(i.description));
    const specPan = spectra.items.find((i) => /Drag-to-Pan/i.test(i.description));
    const specBrush = spectra.items.find((i) => /Velocity Brush/i.test(i.description));
    assert.ok(specUndo && specUndo.keys.includes('Mod+Z') && shortcutScope(spectra, specUndo) === SPECTRA_PANE_SHORTCUT_SCOPE);
    assert.ok(specRedo && specRedo.keys.includes('Mod+Shift+Z') && shortcutScope(spectra, specRedo) === SPECTRA_PANE_SHORTCUT_SCOPE);
    assert.ok(specReset && specReset.keys.includes('Mod+0') && shortcutScope(spectra, specReset) === SPECTRA_PANE_SHORTCUT_SCOPE);
    assert.ok(specWheel && specWheel.keys.includes('Scroll'));
    assert.ok(specPan && specPan.keys.includes('Drag'));
    assert.ok(specBrush && specBrush.keys.includes('Shift+Drag'));

    // 4. Analysis Workspace
    const analysis = byId.get('analysis');
    assert.ok(analysis, 'SHORTCUT_GROUPS must include analysis group');
    assert.equal(analysis.scope, ANALYSIS_PANE_SHORTCUT_SCOPE);
    const anaDescs = analysis.items.map((i) => i.description);
    assert.ok(anaDescs.some((d) => /Analysis View \/ Filter Undo/i.test(d)));
    assert.ok(anaDescs.some((d) => /Analysis View \/ Filter Redo/i.test(d)));
    assert.ok(anaDescs.some((d) => /Phase-Diagram Colormap/i.test(d)));
    assert.ok(anaDescs.some((d) => /Auto-Scale vmin \/ vmax/i.test(d)));
  });

  it('mirrors all 4 Pro-Studio groups into HelpModal Shortcuts & Links HTML', () => {
    const html = renderHelpShortcutsHtml();
    for (const groupId of ['maps2d', 'camera', 'spectra', 'analysis']) {
      assert.ok(
        html.includes(`data-help-shortcuts-group="${groupId}"`),
        `HelpModal must render shortcut group ${groupId}`,
      );
    }
    assert.ok(html.includes(MAPS_2D_SHORTCUT_SCOPE));
    assert.ok(html.includes(SPECTRA_PANE_SHORTCUT_SCOPE));
    assert.ok(html.includes(ANALYSIS_PANE_SHORTCUT_SCOPE));
  });
});

describe('Pro-Studio Command Palette Discovery (Mod+K)', () => {
  it('surfaces all 2D Maps Pro-Studio actions and shortcuts via search', () => {
    const h = openPalette();
    const { titles } = h.search('2d maps');
    for (const expected of [
      '2D Maps: Aperture Undo',
      '2D Maps: Aperture Redo',
      '2D Maps: Clear / Delete Aperture',
      '2D Maps: Toggle Colormap Invert (_r)',
      '2D Maps: Auto-Scale vmin / vmax',
      '2D Maps: Toggle Right Rail Collapse',
    ]) {
      assert.ok(titles.includes(expected), `Searching "2d maps" must find "${expected}"`);
    }
  });

  it('surfaces 3D Viewport Camera Undo/Redo and Canonical Views via search', () => {
    mod.workspaceRouter.setActive('cgm');
    mod.store.patch({ layoutMode: 'split' });
    const presetsCalled: string[] = [];
    const h = openPalette({
      onCameraPreset: (preset) => presetsCalled.push(preset),
    });

    const { titles: camTitles } = h.search('3d viewport');
    assert.ok(camTitles.includes('3D Viewport: Camera Undo'));
    assert.ok(camTitles.includes('3D Viewport: Camera Redo'));

    const { titles: canonTitles } = h.search('canonical view');
    for (const expected of [
      'Camera: Face-on',
      'Camera: Edge-on',
      'Camera: Isometric',
      'Camera: Reset',
    ]) {
      assert.ok(canonTitles.includes(expected), `Searching "canonical view" must find "${expected}"`);
    }

    h.clickRow('Camera: Face-on');
    assert.deepEqual(presetsCalled, ['face-on']);
  });

  it('surfaces all Spectra Pane Pro-Studio shortcuts via search', () => {
    const h = openPalette();
    const { titles } = h.search('spectra pane');
    for (const expected of [
      'Spectra: Undo Zoom / Pan',
      'Spectra: Redo Zoom / Pan',
      'Spectra: Reset Zoom',
      'Spectra: Wheel Zoom-to-Cursor',
      'Spectra: Drag-to-Pan',
      'Spectra: Velocity Brush (Shift+Drag)',
    ]) {
      assert.ok(titles.includes(expected), `Searching "spectra pane" must find "${expected}"`);
    }
  });

  it('surfaces all Analysis Workspace Pro-Studio shortcuts and switches to Spectra/Analysis workspace cleanly', () => {
    const switchedWorkspaces: string[] = [];
    mod.workspaceRouter.setActive('fits');
    const h = openPalette({
      onSelectWorkspace: (ws) => {
        switchedWorkspaces.push(ws);
        mod.workspaceRouter.setActive(ws);
      },
    });

    const { titles } = h.search('analysis workspace');
    for (const expected of [
      'Analysis: Undo View / Filter',
      'Analysis: Redo View / Filter',
      'Analysis: Phase-Diagram Colormap Invert (_r)',
      'Analysis: Phase-Diagram Auto vmin / vmax',
    ]) {
      assert.ok(titles.includes(expected), `Searching "analysis workspace" must find "${expected}"`);
    }

    // Clicking an Analysis action switches cleanly to the Spectra/Analysis workspace
    h.clickRow('Analysis: Phase-Diagram Auto vmin / vmax');
    assert.equal(switchedWorkspaces.includes('spectra'), true);
  });

  it('switches to 2D Maps (fits) workspace cleanly when running a 2D Maps palette action', () => {
    const switchedWorkspaces: string[] = [];
    mod.workspaceRouter.setActive('cgm');
    const h = openPalette({
      onSelectWorkspace: (ws) => {
        switchedWorkspaces.push(ws);
        mod.workspaceRouter.setActive(ws);
      },
    });

    h.search('2d maps colormap invert');
    h.clickRow('2D Maps: Toggle Colormap Invert (_r)');
    assert.deepEqual(switchedWorkspaces, ['fits']);
  });

  it('reveals the Spectra pane when running Spectra or Analysis commands from full-width 3D (layoutMode === 3d)', () => {
    const switchedWorkspaces: string[] = [];
    mod.workspaceRouter.setActive('cgm');
    mod.store.patch({ layoutMode: '3d' });
    const h = openPalette({
      onSelectWorkspace: (ws) => {
        switchedWorkspaces.push(ws);
        mod.workspaceRouter.setActive(ws);
      },
    });

    h.search('spectra reset zoom');
    h.clickRow('Spectra: Reset Zoom');
    assert.deepEqual(switchedWorkspaces, ['spectra']);
    assert.equal(mod.workspaceRouter.getActive(), 'spectra');
  });

  it('waits for lazily-mounted workspace controls before activating them', async () => {
    mod.workspaceRouter.setActive('cgm');
    let clicked = 0;
    let mounted = false;
    const origQuerySelector = (document as unknown as { querySelector?: unknown }).querySelector;
    (document as unknown as { querySelector: (sel: string) => unknown }).querySelector = (sel: string) => {
      if (mounted && sel === '[data-action="cmap-invert"]') {
        return { disabled: false, click: () => { clicked += 1; } };
      }
      return null;
    };
    try {
      const h = openPalette({
        onSelectWorkspace: (ws) => {
          mod.workspaceRouter.setActive(ws);
          setTimeout(() => {
            mounted = true;
          }, 30);
        },
      });
      h.search('2d maps colormap invert');
      h.clickRow('2D Maps: Toggle Colormap Invert (_r)');
      assert.equal(clicked, 0, 'button is not yet mounted synchronously');
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(clicked, 1, 'CommandPalette must activate lazily-mounted control once available');
    } finally {
      if (origQuerySelector === undefined) {
        delete (document as unknown as { querySelector?: unknown }).querySelector;
      } else {
        (document as unknown as { querySelector?: unknown }).querySelector = origQuerySelector;
      }
    }
  });
});
