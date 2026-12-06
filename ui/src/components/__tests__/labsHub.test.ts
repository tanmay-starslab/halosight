import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import { toggleShowExplanationsPreference } from '../../lib/scienceExplainer';
import {
  LAB_FAVORITES_STORAGE_KEY,
  clearLabFavorites,
  favoriteKeyForLab,
  favoriteKeyForToolkit,
  getLabFavorites,
  resetLabFavoritesCacheForTests,
  toggleLabFavorite,
} from '../../state/labFavorites';
import { store } from '../../state/store';
import { withDom } from '../../test/domHarness';
import {
  LABS_HUB_CATALOG,
  LABS_HUB_CATEGORIES,
  LABS_HUB_PANEL_ID,
  filterLabsHubEntries,
  labsHubTabId,
  resolveFocusTrapTarget,
} from '../LabsHubModal';
import { LabsHubModal } from '../LabsHubModal';
import { StudioWorkspace } from '../StudioWorkspace';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const NON_LAB_PALETTE_OPENERS = new Set([
  'onOpenSettings',
  'onOpenShortcuts',
  'onOpenLabsHub',
  'onOpenDocs',
]);

describe('LabsHubModal catalog completeness and invariants', () => {
  it('registers every lab opener from CommandPaletteActions with zero missing labs', () => {
    const cpSrc = src('components/CommandPalette.ts');
    const ifaceMatch = cpSrc.match(/export interface CommandPaletteActions \{([\s\S]*?)\n\}/);
    assert.ok(ifaceMatch, 'CommandPaletteActions interface not found');

    const paletteLabOpeners = Array.from(
      ifaceMatch[1].matchAll(/^\s*(onOpen[A-Za-z0-9_]+)\??:/gm),
      (m) => m[1],
    ).filter((name) => !NON_LAB_PALETTE_OPENERS.has(name));

    const hubActionKeys = new Set<string>(LABS_HUB_CATALOG.map((entry) => entry.actionKey));

    for (const opener of paletteLabOpeners) {
      assert.ok(
        hubActionKeys.has(opener),
        `CommandPalette lab opener "${opener}" is missing from LABS_HUB_CATALOG`,
      );
    }

    assert.ok(
      hubActionKeys.has('onToggleNotebookConsole'),
      'Notebook Console toggle is missing from LABS_HUB_CATALOG',
    );
    assert.ok(
      hubActionKeys.has('onOpenIonZoom'),
      'Ion Zoom opener is missing from LABS_HUB_CATALOG',
    );
    assert.ok(
      hubActionKeys.has('onOpenHdf5'),
      'Open Simulation & TNG opener is missing from LABS_HUB_CATALOG',
    );
  });

  it('wires every catalog actionKey inside main.ts LabsHubModal options and registers modalManager', () => {
    const mainSrc = src('main.ts');
    const hubMatch = mainSrc.match(
      /const labsHubModalOptions:\s*LabsHubModalOptions\s*=\s*\{([\s\S]*?)\n  \};/,
    );
    assert.ok(hubMatch, 'labsHubModalOptions not found in main.ts');

    const wiredKeys = new Set(
      Array.from(hubMatch[1].matchAll(/^\s*([A-Za-z0-9_]+)\s*:/gm), (m) => m[1]),
    );

    for (const entry of LABS_HUB_CATALOG) {
      assert.ok(
        wiredKeys.has(entry.actionKey),
        `LABS_HUB_CATALOG actionKey "${entry.actionKey}" (${entry.title}) is not wired in main.ts`,
      );
    }

    assert.match(mainSrc, /createLazyModal\(\s*'labsHub'/);
  });

  it('has unique IDs, unique actionKeys, and non-empty categories', () => {
    const ids = new Set<string>();
    const keys = new Set<string>();
    for (const entry of LABS_HUB_CATALOG) {
      assert.ok(!ids.has(entry.id), `Duplicate lab id: ${entry.id}`);
      assert.ok(!keys.has(entry.actionKey), `Duplicate actionKey: ${entry.actionKey}`);
      ids.add(entry.id);
      keys.add(entry.actionKey);
    }

    assert.equal(LABS_HUB_CATEGORIES.length, 6, 'Expected All + 5 science/compute categories');
    for (const cat of LABS_HUB_CATEGORIES) {
      if (cat.id === 'all') continue;
      const count = LABS_HUB_CATALOG.filter((e) => e.category === cat.id).length;
      assert.ok(count > 0, `Category "${cat.id}" has zero entries`);
    }
  });

  it('contains zero dot separators in category labels, titles, and descriptions', () => {
    const forbidden = ['\u00b7', '\u2022'];
    for (const cat of LABS_HUB_CATEGORIES) {
      for (const ch of forbidden) {
        assert.ok(!cat.label.includes(ch), `Forbidden dot separator in category "${cat.label}"`);
      }
    }
    for (const entry of LABS_HUB_CATALOG) {
      for (const ch of forbidden) {
        assert.ok(!entry.title.includes(ch), `Forbidden dot separator in title "${entry.title}"`);
        assert.ok(
          !entry.description.includes(ch),
          `Forbidden dot separator in description for "${entry.title}": ${entry.description}`,
        );
      }
    }
  });

  it('filters entries cleanly by category and multi-token search query', () => {
    const all = filterLabsHubEntries(LABS_HUB_CATALOG, 'all', '');
    assert.equal(all.length, LABS_HUB_CATALOG.length);

    const cgm = filterLabsHubEntries(LABS_HUB_CATALOG, 'cgm-spectroscopy', '');
    assert.ok(cgm.length > 0 && cgm.every((e) => e.category === 'cgm-spectroscopy'));

    const voigt = filterLabsHubEntries(LABS_HUB_CATALOG, 'all', 'voigt aod');
    assert.equal(voigt.length, 1);
    assert.equal(voigt[0].id, 'voigt-lab');

    const slurm = filterLabsHubEntries(LABS_HUB_CATALOG, 'data-compute', 'slurm');
    assert.equal(slurm.length, 1);
    assert.equal(slurm[0].id, 'remote-compute');

    const crossCategoryEmpty = filterLabsHubEntries(LABS_HUB_CATALOG, 'high-energy', 'voigt');
    assert.equal(crossCategoryEmpty.length, 0);
  });
});

describe('Left Sidebar Quick Shortcuts', () => {
  it('removes redundant Atlas header and duplicate shortcuts, providing customizable Quick Shortcuts', () => {
    const railSrc = src('components/ScaleRail.ts');
    const storeSrc = src('state/shortcutsStore.ts');
    assert.ok(
      !railSrc.includes('Open Simulation'),
      'Duplicate Open Simulation button should be removed from ScaleRail.ts',
    );
    assert.ok(
      !railSrc.includes('data-slot="atlas-title"'),
      'Redundant Atlas header banner should be removed from ScaleRail.ts',
    );
    assert.ok(
      !railSrc.includes('rail-explore-panel'),
      'Duplicate hardcoded Explore & Labs section should be removed from ScaleRail.ts',
    );
    assert.ok(
      !railSrc.includes('All Labs') && railSrc.includes('data-action="customize-shortcuts"'),
      'ScaleRail keeps Customize; the Labs Hub opens from the header Labs button, not an All Labs copy',
    );
    for (const defaultId of [
      'voigt-lab',
      'ion-zoom',
      'blind-finder',
      'multisim-compare',
      'remote-compute',
    ]) {
      assert.ok(
        storeSrc.includes(`'${defaultId}'`),
        `Missing default quick shortcut "${defaultId}" in shortcutsStore.ts`,
      );
    }
  });
});

describe('LabsHubModal WCAG 2.2 AA ARIA linkage and focus trap', () => {
  it('wires tablist <-> tabpanel ARIA linkage and polite live region on count badge', () => {
    assert.equal(LABS_HUB_PANEL_ID, 'labs-hub-panel');
    for (const cat of LABS_HUB_CATEGORIES) {
      assert.equal(labsHubTabId(cat.id), `labs-hub-tab-${cat.id}`);
    }

    const modalSrc = src('components/LabsHubModal.ts');
    assert.ok(modalSrc.includes('id="${labsHubTabId(cat.id)}"'), 'Category tabs must have id="labs-hub-tab-<cat>"');
    assert.ok(modalSrc.includes('aria-controls="${LABS_HUB_PANEL_ID}"'), 'Category tabs must reference aria-controls="labs-hub-panel"');
    assert.ok(modalSrc.includes('id="${LABS_HUB_PANEL_ID}"'), 'Body panel must have id="labs-hub-panel"');
    assert.ok(modalSrc.includes('role="tabpanel"'), 'Body panel must have role="tabpanel"');
    assert.ok(
      modalSrc.includes('aria-labelledby="${labsHubTabId(this.activeCategory)}"'),
      'Body panel must initialize aria-labelledby to active tab id',
    );
    assert.ok(
      modalSrc.includes("this.bodyEl.setAttribute('aria-labelledby', labsHubTabId(this.activeCategory))"),
      'syncTabs() must update aria-labelledby on category switch',
    );
    assert.ok(
      modalSrc.includes('data-slot="count" aria-live="polite" aria-atomic="true"'),
      'Count badge must declare aria-live="polite" aria-atomic="true"',
    );
  });

  it('traps Tab and Shift+Tab focus within .labs-hub-window', () => {
    const items = ['search', 'close', 'tab-all', 'card-1'];

    // Forward Tab on last element wraps to first
    assert.equal(resolveFocusTrapTarget(items, 'card-1', true, false), 'search');
    // Shift+Tab on first element wraps to last
    assert.equal(resolveFocusTrapTarget(items, 'search', true, true), 'card-1');
    // Interior elements allow normal browser tab traversal
    assert.equal(resolveFocusTrapTarget(items, 'close', true, false), null);
    assert.equal(resolveFocusTrapTarget(items, 'tab-all', true, true), null);
    // Focus outside modal or null is pulled back inside
    assert.equal(resolveFocusTrapTarget(items, 'outside', false, false), 'search');
    assert.equal(resolveFocusTrapTarget(items, 'outside', false, true), 'card-1');
    assert.equal(resolveFocusTrapTarget(items, null, false, false), 'search');
    // Single focusable stays pinned
    assert.equal(resolveFocusTrapTarget(['only'], 'only', true, false), 'only');
    assert.equal(resolveFocusTrapTarget(['only'], 'only', true, true), 'only');
    // Empty focusables fall back to dialog container
    assert.equal(resolveFocusTrapTarget([], null, false, false), 'container');

    const modalSrc = src('components/LabsHubModal.ts');
    assert.ok(modalSrc.includes('new ModalFocusTrap(this.el)'), 'LabsHubModal must delegate Tab trapping to ModalFocusTrap');
    assert.ok(!modalSrc.includes("if (e.key === 'Tab')"), 'LabsHubModal must not duplicate Tab trapping alongside ModalFocusTrap');
    assert.ok(modalSrc.includes('tabindex="-1"'), '.labs-hub-window must be programmatically focusable as fallback');
    assert.ok(
      modalSrc.includes('this.toolkitsGridEl.querySelector<HTMLButtonElement>(\'[data-action="open-toolkit"]\')'),
      'Search Enter/ArrowDown must fall back to toolkitsGridEl open-toolkit button',
    );
  });

  it('handles open/close/single-Tab-trap, handoff restoreFocus:false, rAF guard, and destroy cleanup in happy-dom', async () => {
    await withDom(async ({ window, document }) => {
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const trigger = document.createElement('button');
      trigger.textContent = 'Open Labs';
      document.body.appendChild(trigger);
      trigger.focus();

      let launchedLab = 0;
      let launchedToolkit = '';
      let floatedToolkit = '';
      let openedBackendSettings: string | undefined;

      const hub = new LabsHubModal({
        onOpenVoigtLab: () => {
          launchedLab += 1;
        },
        onOpenToolkit: (id) => {
          launchedToolkit = id;
        },
        onFloatToolkit: (id) => {
          floatedToolkit = id;
        },
        onOpenBackendSettings: (id) => {
          openedBackendSettings = id ?? '';
        },
      });
      document.body.appendChild(hub.el);

      try {
        hub.open();
        assert.equal(hub.isOpen(), true);
        assert.equal(hub.el.getAttribute('aria-hidden'), 'false');

        // Wait for open() rAF to focus searchInput
        await new Promise((r) => setTimeout(r, 20));
        const searchInput = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]');
        assert.ok(searchInput);
        assert.equal(document.activeElement, searchInput);

        // Single Tab press must move focus cleanly by ONE step (no double-trap skipping)
        const closeBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="close"]')!;
        const starredBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="toggle-starred-filter"]')!;
        starredBtn.focus();
        const tabEv = new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
        document.dispatchEvent(tabEv as unknown as Event);
        // Starred -> Toolkits (not last, so ModalFocusTrap lets native Tab proceed without preventDefault)
        assert.equal(tabEv.defaultPrevented, false);

        // Shift+Tab on first focusable (searchInput) wraps ONCE to the last focusable, not double-jumping
        searchInput.focus();
        const shiftTabEv = new window.KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        document.dispatchEvent(shiftTabEv as unknown as Event);
        assert.equal(shiftTabEv.defaultPrevented, true);
        assert.notEqual(document.activeElement, searchInput);
        assert.ok(hub.el.contains(document.activeElement));

        // Handoff via lab card must close silently with restoreFocus:false (must NOT pull focus back to trigger)
        const nextModalBtn = document.createElement('button');
        document.body.appendChild(nextModalBtn);
        const card = hub.el.querySelector<HTMLButtonElement>('.labs-hub-card[data-action-key="onOpenVoigtLab"]')!;
        hub.getActions().onOpenVoigtLab = () => {
          launchedLab += 1;
          nextModalBtn.focus();
        };
        card.click();
        assert.equal(launchedLab, 1);
        assert.equal(hub.isOpen(), false);
        assert.equal(document.activeElement, nextModalBtn);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(document.activeElement, nextModalBtn, 'rAF from focusTrap.deactivate must not steal focus after handoff');

        // Handoff via toolkit button, float-toolkit, mission card, and backend settings
        hub.open();
        await new Promise((r) => setTimeout(r, 20));
        const tkBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="open-toolkit"]')!;
        tkBtn.focus();
        tkBtn.click();
        assert.ok(launchedToolkit.length > 0);
        assert.equal(hub.isOpen(), false);
        assert.notEqual(document.activeElement, trigger);

        hub.open();
        await new Promise((r) => setTimeout(r, 20));
        const floatBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="float-toolkit"]')!;
        floatBtn.click();
        assert.ok(floatedToolkit.length > 0);
        assert.equal(hub.isOpen(), false);

        hub.open();
        await new Promise((r) => setTimeout(r, 20));
        const backendBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="open-backend-settings"]');
        if (backendBtn) {
          backendBtn.click();
          assert.notEqual(openedBackendSettings, undefined);
          assert.equal(hub.isOpen(), false);
        }

        // Open and close immediately before rAF fires -> open() rAF must NOT refocus searchInput
        trigger.focus();
        hub.open();
        hub.close({ restoreFocus: false });
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(hub.isOpen(), false);
        assert.notEqual(document.activeElement, searchInput);

        // Escape restores focus to trigger when closed normally
        trigger.focus();
        hub.open();
        await new Promise((r) => setTimeout(r, 20));
        closeBtn.focus();
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(hub.isOpen(), false);
        assert.equal(document.activeElement, trigger);

        // renderGrid must not run while closed on favorite toggles, and destroy() must unsubscribe showExplanations
        let renderCalls = 0;
        const origRenderGrid = (hub as unknown as { renderGrid: () => void }).renderGrid.bind(hub);
        (hub as unknown as { renderGrid: () => void }).renderGrid = () => {
          renderCalls += 1;
          origRenderGrid();
        };
        toggleLabFavorite(favoriteKeyForLab(LABS_HUB_CATALOG[0].id));
        assert.equal(renderCalls, 0, 'renderGrid must be skipped while LabsHubModal is closed');

        let syncIntuitionCalls = 0;
        const origSyncIntuition = (hub as unknown as { syncPhysicalIntuition: (m: 'explorer' | 'research') => void }).syncPhysicalIntuition.bind(hub);
        (hub as unknown as { syncPhysicalIntuition: (m: 'explorer' | 'research') => void }).syncPhysicalIntuition = (m) => {
          syncIntuitionCalls += 1;
          origSyncIntuition(m);
        };
        hub.destroy();
        toggleShowExplanationsPreference(store.get().uiMode, store.get().experienceMode);
        assert.equal(syncIntuitionCalls, 0, 'destroy() must unsubscribe subscribeShowExplanations');
      } finally {
        hub.destroy();
        clearLabFavorites();
        resetLabFavoritesCacheForTests();
      }
    });
  });

  it('syncs labFavorites across storage events and distinguishes StudioWorkspace Starred Labs vs LabsHubModal Starred', async () => {
    await withDom(async ({ window, document }) => {
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const studio = new StudioWorkspace({ actions: {} });
      const hub = new LabsHubModal({});
      document.body.appendChild(studio.el);
      document.body.appendChild(hub.el);

      try {
        const studioLabel = studio.el.querySelector('[data-action="toggle-starred-filter"] span:not(.cgs-starred-count)');
        assert.equal(studioLabel?.textContent?.trim(), 'Starred Labs');

        const labKey = favoriteKeyForLab(LABS_HUB_CATALOG[0].id);
        const tkKey = favoriteKeyForToolkit('grizli');

        // Simulate another tab/popout window updating localStorage and firing a StorageEvent
        const nextPayload = JSON.stringify([labKey, tkKey]);
        window.localStorage.setItem(LAB_FAVORITES_STORAGE_KEY, nextPayload);
        window.dispatchEvent(
          new window.StorageEvent('storage', {
            key: LAB_FAVORITES_STORAGE_KEY,
            newValue: nextPayload,
          }),
        );

        const favs = getLabFavorites();
        assert.equal(favs.has(labKey), true);
        assert.equal(favs.has(tkKey), true);

        const studioCount = studio.el.querySelector('[data-slot="studio-starred-count"]')?.textContent;
        const hubCount = hub.el.querySelector('[data-slot="starred-count"]')?.textContent;
        assert.equal(studioCount, '1', 'StudioWorkspace counts starred labs only');
        assert.equal(hubCount, '2', 'LabsHubModal counts starred labs + toolkits');
      } finally {
        studio.destroy();
        hub.destroy();
        clearLabFavorites();
        resetLabFavoritesCacheForTests();
      }
    });
  });
});
