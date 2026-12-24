import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';
import {
  subscribeShowExplanations,
  toggleShowExplanationsPreference,
  writeShowExplanationsPreference,
} from '../../lib/scienceExplainer';
import { resetBackendsStatusCacheForTests, setCachedBackendsStatus } from '../../lib/backendProvenance';
import { resetLabsListCacheForTests, setCachedLabsList } from '../../lib/labClient';
import { settingsStore } from '../../state/settings';
import { DEFAULT_SHORTCUT_IDS } from '../../state/shortcutsStore';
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
  LabsHubModal,
  type LabsHubActions,
  filterLabsHubEntries,
  labsHubStatusText,
  labsHubTabId,
  resolveFocusTrapTarget,
} from '../LabsHubModal';
import { StudioWorkspace } from '../StudioWorkspace';

const src = (rel: string) => readFileSync(resolve(process.cwd(), 'src', rel), 'utf8');

const NON_LAB_PALETTE_OPENERS = new Set([
  'onOpenSettings',
  'onOpenShortcuts',
  'onOpenLabsHub',
  'onOpenDocs',
  'onOpenDreams',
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
        DEFAULT_SHORTCUT_IDS.includes(defaultId),
        `Missing default quick shortcut "${defaultId}" in DEFAULT_SHORTCUT_IDS`,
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
        const menuTrigger = hub.el.querySelector<HTMLButtonElement>('[data-action="open-window-mode-menu"]')!;
        menuTrigger.click();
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
        const studioLabel = studio.el.querySelector('[data-action="toggle-starred-filter"] span');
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

        // Starred totals live in the filter tooltips (owner rule: no count badges).
        const studioCount = starredInTooltip(studio.el);
        const hubCount = starredInTooltip(hub.el);
        assert.equal(studioCount, '2', 'StudioWorkspace and LabsHubModal share canonical toolkit favorite keys');
        assert.equal(hubCount, '2', 'LabsHubModal counts starred labs + toolkits without double-counting');
      } finally {
        studio.destroy();
        hub.destroy();
        clearLabFavorites();
        resetLabFavoritesCacheForTests();
      }
    });
  });
});

function starredInTooltip(root: HTMLElement): string | undefined {
  const tip = root.querySelector<HTMLElement>('[data-action="toggle-starred-filter"]')?.dataset.tooltip ?? '';
  return /\((\d+) starred/.exec(tip)?.[1];
}

function createStubActions(overrides: Partial<LabsHubActions> = {}): LabsHubActions {
  const actions: Record<string, () => void> = {};
  for (const entry of LABS_HUB_CATALOG) {
    actions[entry.actionKey] = () => {};
  }
  return {
    ...(actions as unknown as LabsHubActions),
    ...overrides,
  };
}

describe('LabsHubModal live DOM lifecycle, starring parity, category tabs, and focus management', () => {
  it('synchronizes starring across Dual-Engine Toolkits, catalog grid, and StudioWorkspace without double-counting', async () => {
    await withDom(async ({ document }) => {
      resetBackendsStatusCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      assert.equal(favoriteKeyForLab('cloudy-toolkit'), favoriteKeyForToolkit('cloudy'));
      assert.equal(favoriteKeyForLab('prospector-toolkit'), favoriteKeyForToolkit('prospector'));
      assert.equal(favoriteKeyForLab('voigt-lab'), 'voigt-lab');

      const actions = createStubActions();
      const hub = new LabsHubModal(actions);
      const studio = new StudioWorkspace({ actions });
      document.body.appendChild(hub.el);
      document.body.appendChild(studio.el);

      try {
        hub.open();
        const tkStarBtn = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="toolkits-grid"] [data-favorite-id="toolkit:cloudy"]',
        );
        assert.ok(tkStarBtn, 'Dual-Engine Toolkits card star button for cloudy must exist');
        tkStarBtn.click();

        assert.equal(starredInTooltip(hub.el), '1', 'starred total must not double-count toolkit + catalog');

        const catalogStarBtn = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="grid"] [data-lab-id="cloudy-toolkit"] [data-action="toggle-star"]',
        );
        assert.ok(catalogStarBtn, 'Catalog card star button for cloudy-toolkit must exist');
        assert.equal(catalogStarBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(catalogStarBtn.dataset.favoriteId, 'toolkit:cloudy');

        assert.equal(starredInTooltip(studio.el), '1');
        const studioCardStar = studio.el.querySelector<HTMLButtonElement>(
          '[data-lab-id="cloudy-toolkit"] [data-action="toggle-star"]',
        );
        assert.equal(studioCardStar?.getAttribute('aria-pressed'), 'true');

        // Filter to Starred view and confirm count badge is 1 starred (not 2 starred)
        const starredFilterBtn = hub.el.querySelector<HTMLButtonElement>(
          '[data-action="toggle-starred-filter"]',
        )!;
        starredFilterBtn.click();
        const countEl = hub.el.querySelector<HTMLElement>('[data-slot="count"]')!;
        assert.equal(countEl.textContent, '1 starred');

        // Unstar from StudioWorkspace and confirm LabsHubModal updates immediately
        studioCardStar!.click();
        assert.equal(starredInTooltip(hub.el), '0');
        assert.equal(countEl.textContent, '0 starred');
      } finally {
        hub.destroy();
        studio.destroy();
        clearLabFavorites();
        resetLabFavoritesCacheForTests();
      }
    });
  });

  it('renders a calm hub: one neutral engine label per toolkit, no count badges or coloured pills', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      let openedBackendSettings: string | undefined;
      const hub = new LabsHubModal({
        ...createStubActions(),
        onOpenBackendSettings: (id) => {
          openedBackendSettings = id;
        },
      });
      document.body.appendChild(hub.el);
      try {
        hub.open();
        const win = hub.el.querySelector<HTMLElement>('.labs-hub-window')!;
        for (const sel of ['.labs-hub-tab-count', '.cgs-starred-count', '.labs-hub-toolkit-badge', '.cgs-cat-pill', '.labs-hub-provenance-pill', '.labs-hub-toolkit-badges']) {
          assert.equal(win.querySelectorAll(sel).length, 0, `${sel} must not render`);
        }
        const toolkitsBtn = win.querySelector<HTMLButtonElement>('[data-action="toggle-toolkits-filter"]')!;
        assert.equal(toolkitsBtn.textContent?.trim(), 'Toolkits');
        assert.doesNotMatch(win.textContent ?? '', /Instant|Dual-Engine|First 60 Seconds|Native Upstream|Built-in Preview/);

        const cards = win.querySelectorAll<HTMLElement>('.labs-hub-toolkit-card');
        assert.ok(cards.length > 0);
        for (const card of cards) {
          const labels = card.querySelectorAll<HTMLButtonElement>('.labs-hub-status');
          assert.equal(labels.length, 1, 'exactly one engine label per toolkit card');
          assert.match(labels[0].textContent ?? '', /^(Real upstream|Installed|Preview|Needs setup|Checking…)$/);
        }
        const first = cards[0].querySelector<HTMLButtonElement>('.labs-hub-status')!;
        first.click();
        assert.equal(openedBackendSettings, cards[0].dataset.toolkitId, 'engine label still opens Scientific Backends');

        // Honest provenance: an installed upstream package in auto mode reads "Real upstream", a missing one "Needs setup".
        hub.open(); // the label click above closes the hub to open Settings
        const pkg = (id: string, installed: boolean) => ({
          id, toolkit_id: id, name: id, category: 'test', kind: 'python', import_name: id, pip_package: id,
          installed, version: installed ? '23.01' : null, mode: 'auto', install_cmd: `pip install ${id}`,
        });
        setCachedBackendsStatus({
          ok: true, python_version: '3.11.9', python_executable: '/usr/bin/python3', env_type: 'venv', env_name: 'test',
          total_packages: 2, installed_packages: 1, modes: {}, packages: [pkg('cloudy', true), pkg('prospector', false)],
        } as unknown as Parameters<typeof setCachedBackendsStatus>[0]);
        const engineText = (id: string) =>
          hub.el.querySelector(`.labs-hub-toolkit-card[data-toolkit-id="${id}"] .labs-hub-status`)?.textContent?.trim();
        assert.equal(engineText('cloudy'), 'Real upstream');
        assert.equal(engineText('prospector'), 'Needs setup');
        resetBackendsStatusCacheForTests();

        // Upstream code names stay searchable after the bridge badge is gone.
        hub.open();
        const search = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        search.value = 'FSPS';
        search.dispatchEvent(new window.Event('input') as unknown as Event);
        assert.ok(hub.el.querySelector('[data-slot="toolkits-grid"] [data-toolkit-id="prospector"]'));
      } finally {
        resetBackendsStatusCacheForTests();
        resetLabsListCacheForTests();
        hub.destroy();
      }
    });
  });

  it('lists labs as compact grouped rows with honest status words, real labs first, and arrow-key walking', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);
      try {
        hub.open();
        const win = hub.el.querySelector<HTMLElement>('.labs-hub-window')!;
        // Old pill and badge classes are gone for good.
        for (const sel of ['.labs-hub-provenance-pill', '.labs-hub-toolkit-badges', '.labs-hub-mission-badge-pill']) {
          assert.equal(win.querySelectorAll(sel).length, 0, `${sel} must not exist`);
        }
        const rows = win.querySelectorAll('.labs-hub-toolkit-card, .labs-hub-card-shell');
        assert.ok(rows.length > 100, 'one row per toolkit and per tool');

        // Compact grouped list: category headings render in All view with zero count badges or dot/pipe separators.
        const groups = win.querySelectorAll<HTMLElement>('[data-slot="grid"] .labs-hub-group');
        assert.ok(groups.length >= 5, 'All view groups labs by science/compute category');
        for (const g of groups) {
          const title = g.querySelector('.labs-hub-group-title')?.textContent?.trim() ?? '';
          assert.ok(title.length > 0 && !/\d|\u00b7|\u2022|\|/.test(title), `clean group title: ${title}`);
        }

        // Before probing resolves, upstream toolkits must read "Checking…" (never mislabeled "Preview").
        for (const el of win.querySelectorAll('.labs-hub-status')) {
          assert.match(el.textContent ?? '', /^(Real upstream|Installed|Preview|Needs setup|Checking…)$/);
        }
        for (const row of win.querySelectorAll('.labs-hub-toolkit-card')) {
          assert.equal(row.querySelectorAll('.labs-hub-status').length, 1);
        }
        const pkg = (id: string, installed: boolean) => ({
          id, toolkit_id: id, name: id, category: 'test', kind: 'python', import_name: id, pip_package: id,
          installed, version: installed ? '1' : null, mode: 'auto', install_cmd: `pip install ${id}`,
        });
        setCachedBackendsStatus({
          ok: true, python_version: '3.11.9', python_executable: '/usr/bin/python3', env_type: 'venv', env_name: 't',
          total_packages: 2, installed_packages: 1, modes: {}, packages: [pkg('cloudy', true), pkg('prospector', false)],
        } as unknown as Parameters<typeof setCachedBackendsStatus>[0]);
        const text = (id: string) =>
          hub.el.querySelector(`.labs-hub-toolkit-card[data-toolkit-id="${id}"] .labs-hub-status`)?.textContent?.trim();
        hub.close(); hub.open();
        assert.equal(text('cloudy'), 'Real upstream');
        assert.equal(text('prospector'), 'Needs setup');
        resetBackendsStatusCacheForTests();
        hub.close(); hub.open();
        assert.equal(text('prospector'), 'Checking…');

        // Search filters instantly.
        const search = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        search.value = 'voigt';
        search.dispatchEvent(new window.Event('input') as unknown as Event);
        const n = hub.el.querySelectorAll('.labs-hub-toolkit-card, .labs-hub-card-shell').length;
        assert.ok(n > 0 && n < rows.length);

        // Arrow keys walk the rows and ArrowUp from the first row returns to search.
        search.value = '';
        search.dispatchEvent(new window.Event('input') as unknown as Event);
        const opens = Array.from(hub.el.querySelectorAll<HTMLElement>('.labs-hub-toolkit-open, .labs-hub-card'));
        opens[0].focus();
        const key = (k: string) =>
          opens.length && document.activeElement!.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }) as unknown as Event,
          );
        key('ArrowDown');
        assert.equal(document.activeElement, opens[1]);
        key('ArrowUp');
        assert.equal(document.activeElement, opens[0]);
        key('ArrowUp');
        assert.equal(document.activeElement, search);
      } finally {
        resetBackendsStatusCacheForTests();
        resetLabsListCacheForTests();
        hub.destroy();
      }
    });
  });

  it('shows Preview ONLY on genuine preview labs, never mislabels manifest-backed or installed upstream toolkits, and sorts real labs first', async () => {
    await withDom(async ({ document }) => {
      resetBackendsStatusCacheForTests();
      resetLabsListCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      const origModes = { ...settingsStore.get().backendModeByToolkit };

      // Unit checks on labsHubStatusText
      assert.equal(
        labsHubStatusText(
          { toolkitId: 'custom', kind: 'preview', label: 'Built-in Preview', mode: 'auto', installed: false, probed: true, version: null, packageIds: [], tooltip: '' },
          { hasUpstreamPackage: false },
        ),
        'Preview',
      );
      assert.equal(
        labsHubStatusText(
          { toolkitId: 'cloudy', kind: 'preview', label: 'Built-in Preview', mode: 'preview', installed: true, probed: true, version: '23', packageIds: ['cloudy'], tooltip: '' },
          { hasUpstreamPackage: true },
        ),
        'Preview',
      );
      assert.equal(
        labsHubStatusText(
          { toolkitId: 'mesa', kind: 'preview', label: 'Built-in Preview', mode: 'auto', installed: true, probed: true, version: '0.4.0', packageIds: ['mesa'], tooltip: '' },
          { labEngine: { available: true, version: '0.4.0', python: 'python3.12' }, labsProbed: true, hasUpstreamPackage: true },
        ),
        'Real upstream',
      );
      assert.equal(
        labsHubStatusText(
          { toolkitId: 'athena', kind: 'preview', label: 'Built-in Preview', mode: 'auto', installed: true, probed: true, version: '1.0', packageIds: ['athena'], tooltip: '' },
          { hasUpstreamPackage: true },
        ),
        'Installed',
      );
      assert.equal(
        labsHubStatusText(
          { toolkitId: 'bagpipes', kind: 'preview', label: 'Built-in Preview', mode: 'auto', installed: false, probed: false, version: null, packageIds: [], tooltip: '' },
          { labEngine: { available: false, version: null, python: 'python3.12', env: 'sed' }, labsProbed: true, hasUpstreamPackage: true },
        ),
        'Needs setup',
      );
      // Non-manifest upstream toolkits must stay Checking… if /api/labs resolves before /api/backends/status.
      assert.equal(
        labsHubStatusText(
          { toolkitId: 'athena', kind: 'preview', label: 'Built-in Preview', mode: 'auto', installed: false, probed: false, version: null, packageIds: [], tooltip: '' },
          { labEngine: null, labsProbed: true, hasUpstreamPackage: true },
        ),
        'Checking…',
      );

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);
      try {
        hub.open();
        setCachedBackendsStatus({
          ok: true,
          python_version: '3.12.0',
          python_executable: 'python3',
          env_type: 'venv',
          env_name: 'test',
          total_packages: 4,
          installed_packages: 3,
          modes: {},
          packages: [
            { id: 'pyneb', toolkit_id: 'pyneb', name: 'PyNeb', category: 'Spec', kind: 'python', import_name: 'pyneb', pip_package: 'PyNeb', installed: true, upstream_exec: true, version: '1.1.32', mode: 'auto', install_cmd: 'pip install PyNeb' },
            { id: 'mesa', toolkit_id: 'mesa', name: 'MESA', category: 'Stars', kind: 'python', import_name: 'mesa_reader', pip_package: 'mesa_reader', installed: true, upstream_exec: false, version: '0.4.0', mode: 'auto', install_cmd: 'pip install mesa-reader' },
            { id: 'athena', toolkit_id: 'athena', name: 'Athena', category: 'Sim', kind: 'python', import_name: 'athena_read', pip_package: 'athena', installed: true, upstream_exec: false, version: '1.0', mode: 'auto', install_cmd: 'pip install athena' },
            { id: 'prospector', toolkit_id: 'prospector', name: 'Prospector', category: 'SED', kind: 'python', import_name: 'prospect', pip_package: 'astro-prospector', installed: false, upstream_exec: true, version: null, mode: 'auto', install_cmd: 'pip install astro-prospector' },
          ],
        } as unknown as Parameters<typeof setCachedBackendsStatus>[0]);
        setCachedLabsList({
          labs: [
            { id: 'mesa', name: 'MESA (mesa_reader)', summary: 'MESA parser', engine: { available: true, version: '0.4.0', python: 'python3.12', env: 'dyn', run_uses_upstream: false } },
            { id: 'enzo-grackle', name: 'Enzo + Grackle', summary: 'Cooling solver', engine: { available: true, version: '1.2', python: 'python3.12', env: 'cgm' } },
            { id: 'bagpipes', name: 'Bagpipes', summary: 'SED fitter', engine: { available: false, version: null, python: 'python3.12', env: 'sed' } },
          ],
        });
        settingsStore.setBackendMode('prospector', 'preview');

        const tkStatus = (id: string) =>
          hub.el.querySelector(`.labs-hub-toolkit-card[data-toolkit-id="${id}"] .labs-hub-status`)?.textContent?.trim();

        // enzo-grackle reads Real upstream; mesa's plain Run is the built-in track, so it reads Installed; unconfigured bagpipes reads Needs setup;
        // installed non-manifest athena reads Installed; only explicit preview override prospector reads Preview.
        assert.equal(tkStatus('mesa'), 'Installed');
        assert.equal(tkStatus('enzo-grackle'), 'Real upstream');
        assert.equal(tkStatus('pyneb'), 'Real upstream');
        assert.equal(tkStatus('bagpipes'), 'Needs setup');
        assert.equal(tkStatus('athena'), 'Installed');
        assert.equal(tkStatus('prospector'), 'Preview');

        // Real upstream toolkits sort ahead of Installed, Needs setup, and Preview.
        const tkIds = Array.from(hub.el.querySelectorAll<HTMLElement>('.labs-hub-toolkit-card')).map(
          (el) => el.dataset.toolkitId,
        );
        assert.ok(tkIds.indexOf('enzo-grackle') < tkIds.indexOf('athena'));
        assert.ok(tkIds.indexOf('athena') < tkIds.indexOf('bagpipes'));
        assert.ok(tkIds.indexOf('bagpipes') < tkIds.indexOf('prospector'));

        // Linked catalog row also reflects manifest-backed status and sorts real labs before unconfigured/preview tools.
        const cosmoGroup = hub.el.querySelector<HTMLElement>('[data-slot="grid"] .labs-hub-group[data-group-category="cosmology-exoplanets"]')!;
        const cosmoIds = Array.from(cosmoGroup.querySelectorAll<HTMLElement>('.labs-hub-card-shell')).map((el) => el.dataset.labId);
        const enzoIdx = cosmoIds.indexOf('enzo-grackle-toolkit');
        const reboundIdx = cosmoIds.indexOf('rebound-toolkit');
        const lssBaoIdx = cosmoIds.indexOf('lss-bao');
        assert.ok(enzoIdx >= 0 && reboundIdx >= 0 && lssBaoIdx >= 0, 'cosmology-exoplanets group must contain enzo-grackle-toolkit, rebound-toolkit, and lss-bao');
        assert.ok(enzoIdx < reboundIdx, 'Real upstream enzo-grackle-toolkit sorts before unconfigured rebound-toolkit');
        assert.ok(enzoIdx < lssBaoIdx, 'Real upstream enzo-grackle-toolkit sorts before preview lss-bao');

        // Also check cgm-spectroscopy group: unconfigured upstream toolkit sorts ahead of pure preview lab.
        const cgmGroup = hub.el.querySelector<HTMLElement>('[data-slot="grid"] .labs-hub-group[data-group-category="cgm-spectroscopy"]')!;
        const cgmIds = Array.from(cgmGroup.querySelectorAll<HTMLElement>('.labs-hub-card-shell')).map((el) => el.dataset.labId);
        const cloudyIdx = cgmIds.indexOf('cloudy-toolkit');
        const voigtIdx = cgmIds.indexOf('voigt-lab');
        assert.ok(cloudyIdx >= 0 && voigtIdx >= 0, 'cgm-spectroscopy group must contain cloudy-toolkit and voigt-lab');
        assert.ok(cloudyIdx < voigtIdx, 'cloudy-toolkit sorts before preview voigt-lab');

        // Contradictory tooltip guard: if prov.installed ('Installed') or prov.kind === 'native' ('Real upstream')
        // coincides with !labEngine.available, tooltip must match the visible label (not say "needs setup").
        setCachedLabsList({
          labs: [
            { id: 'athena', name: 'Athena', summary: 'MHD', engine: { available: false, version: null, python: 'python3.12', env: 'sim' } },
            { id: 'pyneb', name: 'PyNeb', summary: 'Nebular', engine: { available: false, version: null, python: 'python3.12', env: 'spec' } },
          ],
        });
        assert.equal(tkStatus('athena'), 'Installed');
        const athenaTip = hub.el.querySelector<HTMLElement>('.labs-hub-toolkit-card[data-toolkit-id="athena"] .labs-hub-status')?.dataset.tooltip ?? '';
        assert.ok(!/needs setup/i.test(athenaTip), `Installed status tooltip must not claim needs setup: ${athenaTip}`);
        assert.equal(tkStatus('pyneb'), 'Real upstream');
        const pynebTip = hub.el.querySelector<HTMLElement>('.labs-hub-toolkit-card[data-toolkit-id="pyneb"] .labs-hub-status')?.dataset.tooltip ?? '';
        assert.ok(!/needs setup/i.test(pynebTip), `Real upstream status tooltip must not claim needs setup: ${pynebTip}`);

        // Honesty race guard: when /api/labs resolves before /api/backends/status, non-manifest toolkits stay Checking….
        resetBackendsStatusCacheForTests();
        setCachedLabsList({
          labs: [
            { id: 'mesa', name: 'MESA', summary: 'Stars', engine: { available: true, version: '0.4.0', python: 'python3.12', env: 'dyn' } },
          ],
        });
        assert.equal(tkStatus('mesa'), 'Real upstream');
        assert.equal(tkStatus('athena'), 'Checking…');
        assert.equal(tkStatus('cloudy'), 'Checking…');

        // Starred items still pin ahead of unstarred Real upstream items.
        toggleLabFavorite(favoriteKeyForToolkit('prospector'));
        const tkIdsAfterPin = Array.from(hub.el.querySelectorAll<HTMLElement>('.labs-hub-toolkit-card')).map(
          (el) => el.dataset.toolkitId,
        );
        assert.equal(tkIdsAfterPin[0], 'prospector');
        const starredGroup = hub.el.querySelector<HTMLElement>('[data-slot="grid"] .labs-hub-group[data-group-category="starred"]');
        assert.ok(starredGroup?.querySelector('[data-lab-id="prospector-toolkit"]'));
      } finally {
        settingsStore.update({ backendModeByToolkit: origModes });
        resetBackendsStatusCacheForTests();
        resetLabsListCacheForTests();
        clearLabFavorites();
        resetLabFavoritesCacheForTests();
        hub.destroy();
      }
    });
  });

  it('keeps Dual-Engine Toolkits (Pop Out & Scientific Backends) visible on category tabs and prioritizes toolkitsGridEl on search Enter/ArrowDown', async () => {
    await withDom(async ({ document }) => {
      resetBackendsStatusCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const openedToolkits: string[] = [];
      const poppedOutToolkits: string[] = [];
      let openedBackendSettings: string | undefined;

      const hub = new LabsHubModal({
        ...createStubActions(),
        onOpenToolkit: (id) => openedToolkits.push(id),
        onPopOutToolkit: (id) => poppedOutToolkits.push(id),
        onOpenBackendSettings: (id) => {
          openedBackendSettings = id ?? 'global';
        },
      });
      document.body.appendChild(hub.el);

      try {
        hub.open();
        const toolkitsSection = hub.el.querySelector<HTMLElement>('[data-slot="dual-engine-toolkits"]')!;
        for (const cat of LABS_HUB_CATEGORIES) {
          if (cat.id === 'all') continue;
          const tabBtn = hub.el.querySelector<HTMLButtonElement>(`[data-category="${cat.id}"]`)!;
          tabBtn.click();
          assert.equal(
            toolkitsSection.hidden,
            false,
            `Dual-Engine Toolkits section must stay visible on category tab ${cat.id}`,
          );
          const menuTriggers = toolkitsSection.querySelectorAll('[data-action="open-window-mode-menu"]');
          assert.ok(menuTriggers.length > 0, `Window mode menu triggers must render on category tab ${cat.id}`);
          const backendShortcut = toolkitsSection.querySelector<HTMLButtonElement>(
            '.labs-hub-backends-shortcut[data-action="open-backend-settings"]',
          );
          assert.ok(backendShortcut, `Scientific Backends shortcut must exist on category tab ${cat.id}`);
        }

        // Open window mode menu and click Pop Out on a toolkit in a category tab
        const cgmTab = hub.el.querySelector<HTMLButtonElement>('[data-category="cgm-spectroscopy"]')!;
        cgmTab.click();
        const menuTrigger = toolkitsSection.querySelector<HTMLButtonElement>('[data-action="open-window-mode-menu"]')!;
        menuTrigger.click();
        const popoutBtn = hub.el.querySelector<HTMLButtonElement>('[data-slot="window-menu"] [data-action="popout-toolkit"]')!;
        popoutBtn.click();
        assert.equal(poppedOutToolkits.length, 1);

        // Click Scientific Backends shortcut
        const shortcutBtn = toolkitsSection.querySelector<HTMLButtonElement>(
          '.labs-hub-backends-shortcut[data-action="open-backend-settings"]',
        )!;
        shortcutBtn.click();
        assert.equal(openedBackendSettings, 'global');

        // Re-open, filter search to 'cloudy', and verify ArrowDown focuses toolkitsGridEl before gridEl
        hub.open();
        const searchInput = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        searchInput.value = 'cloudy';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));

        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        const topToolkitOpen = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="toolkits-grid"] [data-action="open-toolkit"][data-toolkit-id="cloudy"]',
        );
        assert.equal(document.activeElement, topToolkitOpen);

        // Press Enter from search -> triggers open-toolkit on top toolkit
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        assert.deepEqual(openedToolkits, ['cloudy']);
      } finally {
        hub.destroy();
      }
    });
  });

  it('lists the lab named in the search first, so Enter opens that lab', async () => {
    await withDom(async ({ document }) => {
      resetBackendsStatusCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      const opened: string[] = [];
      const hub = new LabsHubModal({
        ...createStubActions(),
        onOpenDmHaloLab: () => opened.push('dm-halo'),
        onOpenToolkit: (id) => opened.push(id),
      });
      document.body.appendChild(hub.el);
      try {
        for (const [query, expected] of [
          ['dark matter halo', 'dm-halo'],
          ['matter dark', 'dm-halo'],
          ['colossus', 'colossus'],
          ['lenstronomy', 'lenstronomy'],
        ]) {
          hub.open();
          const input = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
          input.value = query;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          const first = hub.el.querySelector<HTMLElement>('.labs-hub-body .labs-hub-toolkit-open, .labs-hub-body .labs-hub-card')!;
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
          assert.ok(document.activeElement === first, `${query}: ArrowDown goes to the first row`);
          input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
          assert.equal(opened.pop(), expected, query);
          assert.deepEqual(opened, []);
        }
      } finally {
        hub.destroy();
      }
    });
  });

  it('cleans up subscribeShowExplanations on destroy, guards open() rAF, and prevents close({ restoreFocus: false }) or Escape focus steal', async () => {
    await withDom(async ({ document }) => {
      resetBackendsStatusCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const openerBtn = document.createElement('button');
      openerBtn.textContent = 'Open Labs';
      document.body.appendChild(openerBtn);

      const externalBtn = document.createElement('button');
      externalBtn.textContent = 'External Target';
      document.body.appendChild(externalBtn);

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);

      try {
        // 1. Rapid open() -> close({ restoreFocus: false }) must not focus searchInput or steal focus back to opener on rAF
        openerBtn.focus();
        hub.open();
        assert.equal(hub.isOpen(), true);
        externalBtn.focus();
        hub.close({ restoreFocus: false });
        assert.equal(hub.isOpen(), false);

        await new Promise((resolve) => setTimeout(resolve, 25));
        assert.equal(
          document.activeElement,
          externalBtn,
          'close({ restoreFocus: false }) and open() rAF guard must not focus searchInput or openerBtn',
        );

        // 2. Escape closes via ModalFocusTrap and restores focus to openerBtn
        openerBtn.focus();
        hub.open();
        const searchInput = hub.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
        searchInput.focus();
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.equal(hub.isOpen(), false);
        assert.equal(document.activeElement, openerBtn);

        // 3. destroy() must unsubscribe subscribeShowExplanations (no leak / no DOM mutation after destroy)
        const explainerToggleBtn = hub.el.querySelector<HTMLButtonElement>('[data-action="toggle-explanations"]')!;
        const initialPressed = explainerToggleBtn.getAttribute('aria-pressed');
        let calls = 0;
        const probeUnsub = subscribeShowExplanations(() => {
          calls += 1;
        });
        hub.destroy();
        writeShowExplanationsPreference(initialPressed !== 'true');
        assert.equal(calls, 1);
        assert.equal(
          explainerToggleBtn.getAttribute('aria-pressed'),
          initialPressed,
          'Destroyed LabsHubModal must no longer react to showExplanations changes',
        );
        probeUnsub();
      } finally {
        hub.destroy();
      }
    });
  });

  it('deduplicates StudioWorkspace at rest to pinned/recent/quick-launch labs, searches full catalog, and opens LabsHub via Browse all labs', async () => {
    await withDom(async ({ window, document }) => {
      resetLabFavoritesCacheForTests();
      clearLabFavorites();
      window.localStorage.removeItem('halosight.recentStudioLabs.v1');

      let openedHubCount = 0;
      const launched: string[] = [];
      const actions = createStubActions({
        onOpenRockstarToolkit: () => launched.push('rockstar'),
      });
      const studio = new StudioWorkspace({
        actions,
        onOpenLabsHub: () => {
          openedHubCount += 1;
        },
      });
      document.body.appendChild(studio.el);

      try {
        const restCards = studio.el.querySelectorAll('.cgs-studio-card');
        assert.ok(
          restCards.length > 0 && restCards.length <= 8,
          `StudioWorkspace at rest must render a compact quick-launch subset (got ${restCards.length})`,
        );
        assert.ok(
          restCards.length < LABS_HUB_CATALOG.length,
          'StudioWorkspace at rest must not duplicate the entire LabsHub catalog',
        );

        // Browse all labs button opens LabsHubModal
        const browseBtn = studio.el.querySelector<HTMLButtonElement>('[data-action="browse-all-labs"]');
        assert.ok(browseBtn, 'Browse all labs button must render in StudioWorkspace');
        assert.equal(browseBtn.textContent?.trim(), 'Browse all labs');
        browseBtn.click();
        assert.equal(openedHubCount, 1);

        // Searching in StudioWorkspace still finds labs outside the default subset
        const searchEl = studio.el.querySelector<HTMLInputElement>('[data-slot="studio-search"]')!;
        searchEl.value = 'rockstar';
        searchEl.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const rockstarCard = studio.el.querySelector<HTMLButtonElement>(
          '.cgs-studio-card[data-lab-id="rockstar-toolkit"]',
        );
        assert.ok(rockstarCard, 'Studio search must still find matching labs from the full catalog');
        rockstarCard.click();
        assert.deepEqual(launched, ['rockstar']);

        // Clearing search returns to compact quick-launch subset, now including the recently launched lab
        searchEl.value = '';
        searchEl.dispatchEvent(new window.Event('input', { bubbles: true }) as unknown as Event);
        const restoredCards = studio.el.querySelectorAll('.cgs-studio-card');
        assert.ok(restoredCards.length <= 8, 'Clearing search restores compact quick-launch subset');
        assert.ok(
          studio.el.querySelector('.cgs-studio-card[data-lab-id="rockstar-toolkit"]'),
          'Recently launched lab stays pinned in Studio quick-launch subset',
        );
      } finally {
        studio.destroy();
        window.localStorage.removeItem('halosight.recentStudioLabs.v1');
        clearLabFavorites();
        resetLabFavoritesCacheForTests();
      }
    });
  });

  it('replaces repeated Float Window / Pop Out buttons in LabsHubModal with an accessible, keyboard-operable window-mode menu', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const floated: string[] = [];
      const popped: string[] = [];
      const hub = new LabsHubModal({
        ...createStubActions(),
        onFloatToolkit: (id) => floated.push(id),
        onPopOutToolkit: (id) => popped.push(id),
      });
      document.body.appendChild(hub.el);

      try {
        hub.open();
        await new Promise((r) => setTimeout(r, 20));

        // Zero inline Float Window / Pop Out buttons rendered across the ~100 cards at rest
        assert.equal(hub.el.querySelectorAll('[data-action="float-toolkit"]').length, 0);
        assert.equal(hub.el.querySelectorAll('[data-action="popout-toolkit"]').length, 0);

        const tkTrigger = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="toolkits-grid"] [data-action="open-window-mode-menu"]',
        )!;
        assert.ok(tkTrigger, 'Toolkit card must render compact window-mode menu trigger');
        assert.equal(tkTrigger.getAttribute('aria-haspopup'), 'menu');
        assert.equal(tkTrigger.getAttribute('aria-expanded'), 'false');
        assert.ok((tkTrigger.getAttribute('aria-label') ?? '').length > 0);

        // Open menu on toolkit card via click
        tkTrigger.click();
        assert.equal(tkTrigger.getAttribute('aria-expanded'), 'true');
        const menu = hub.el.querySelector<HTMLElement>('[data-slot="window-menu"][role="menu"]')!;
        assert.equal(menu.hidden, false);

        const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        assert.equal(items.length, 2, 'Window-mode menu must expose Float Window and Pop Out');
        assert.equal(items[0].dataset.action, 'float-toolkit');
        assert.match(items[0].textContent ?? '', /Float Window/);
        assert.equal(items[1].dataset.action, 'popout-toolkit');
        assert.match(items[1].textContent ?? '', /Pop Out/);
        assert.equal(document.activeElement, items[0], 'Opening menu focuses first menuitem');

        // ArrowDown / ArrowUp navigates menu items
        items[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, items[1]);
        items[1].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, items[0]);

        // Escape closes ONLY the menu (not LabsHubModal) and restores focus to trigger
        document.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(menu.hidden, true);
        assert.equal(tkTrigger.getAttribute('aria-expanded'), 'false');
        assert.equal(hub.isOpen(), true, 'Escape on open window menu must keep LabsHubModal open');
        assert.equal(document.activeElement, tkTrigger, 'Escape must restore focus to menu trigger');

        // Linked lab card also exposes window-mode menu with Pop Out and Float Window
        const labTrigger = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="grid"] .has-toolkit-bar [data-action="open-window-mode-menu"]',
        )!;
        assert.ok(labTrigger, 'Linked lab card must render window-mode menu trigger');
        labTrigger.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(menu.hidden, false);
        const popoutItem = menu.querySelector<HTMLButtonElement>('[data-action="popout-toolkit"]')!;
        popoutItem.click();
        assert.equal(popped.length, 1);
        assert.equal(menu.hidden, true);

        // Float Window from menu invokes onFloatToolkit and closes modal
        tkTrigger.click();
        const floatItem = menu.querySelector<HTMLButtonElement>('[data-action="float-toolkit"]')!;
        floatItem.click();
        assert.equal(floated.length, 1);
        assert.equal(hub.isOpen(), false);
      } finally {
        hub.destroy();
      }
    });
  });

  it('positions window-mode menu relative to .labs-hub-window containing block, handles Tab/Shift+Tab, Home/End, ArrowUp, click-outside/scroll, resize, supportsPopout=false, and grid refresh focus', async () => {
    await withDom(async ({ window, document }) => {
      resetBackendsStatusCacheForTests();
      resetLabFavoritesCacheForTests();
      clearLabFavorites();

      const hub = new LabsHubModal(createStubActions());
      document.body.appendChild(hub.el);

      try {
        hub.open();
        await new Promise((r) => setTimeout(r, 20));

        const winEl = hub.el.querySelector<HTMLElement>('.labs-hub-window')!;
        const bodyEl = hub.el.querySelector<HTMLElement>('[data-slot="body"]')!;
        const tkTrigger = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="toolkits-grid"] [data-action="open-window-mode-menu"]',
        )!;
        const menu = hub.el.querySelector<HTMLElement>('[data-slot="window-menu"][role="menu"]')!;

        // aria-controls is absent while closed
        assert.equal(tkTrigger.hasAttribute('aria-controls'), false);

        // Non-zero dialog offset (simulating 2560x1600 viewport centering a 2000x1400 dialog)
        Object.defineProperty(window, 'innerWidth', { value: 2560, configurable: true });
        Object.defineProperty(window, 'innerHeight', { value: 1600, configurable: true });
        winEl.getBoundingClientRect = () =>
          ({
            left: 280,
            top: 100,
            right: 2280,
            bottom: 1500,
            width: 2000,
            height: 1400,
            x: 280,
            y: 100,
            toJSON: () => ({}),
          }) as DOMRect;
        tkTrigger.getBoundingClientRect = () =>
          ({
            left: 2230,
            top: 220,
            right: 2258,
            bottom: 248,
            width: 28,
            height: 28,
            x: 2230,
            y: 220,
            toJSON: () => ({}),
          }) as DOMRect;

        tkTrigger.click();
        assert.equal(tkTrigger.getAttribute('aria-controls'), 'labs-hub-window-menu');
        // Viewport left = 2258 - 156 = 2102 -> relative to winEl (left 280) = 1822px
        assert.equal(menu.style.left, '1822px', 'Menu left must be relative to .labs-hub-window containing block');
        assert.equal(menu.style.top, '152px', 'Menu top must be relative to .labs-hub-window containing block');

        // Window resize repositions open menu when trigger moves
        tkTrigger.getBoundingClientRect = () =>
          ({
            left: 2246,
            top: 240,
            right: 2274,
            bottom: 268,
            width: 28,
            height: 28,
            x: 2246,
            y: 240,
            toJSON: () => ({}),
          }) as DOMRect;
        window.dispatchEvent(new window.Event('resize'));
        // Right edge clamped inside winRect.right - 8 - menuW = 2272 - 156 = 2116 -> relative 1836px
        assert.equal(menu.style.left, '1836px', 'Menu clamps inside .labs-hub-window right edge on resize');
        assert.equal(menu.style.top, '172px', 'Resize updates vertical offset');

        // Home / End navigation
        let items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        assert.equal(document.activeElement, items[0]);
        items[0].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, items[items.length - 1]);
        items[items.length - 1].dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, items[0]);

        // Tab on first item (Float Window) must preventDefault, close menu, keep modal open, and focus trigger
        const tabFirstEv = new window.KeyboardEvent('keydown', {
          key: 'Tab',
          bubbles: true,
          cancelable: true,
        });
        items[0].dispatchEvent(tabFirstEv as unknown as Event);
        assert.equal(tabFirstEv.defaultPrevented, true, 'Tab on first menu item must be prevented');
        assert.equal(menu.hidden, true);
        assert.equal(tkTrigger.getAttribute('aria-expanded'), 'false');
        assert.equal(tkTrigger.hasAttribute('aria-controls'), false);
        assert.equal(hub.isOpen(), true);
        assert.equal(document.activeElement, tkTrigger);

        // ArrowUp on trigger opens menu with last item focused; Shift+Tab on last item closes deterministically to trigger
        tkTrigger.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }) as unknown as Event,
        );
        items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        assert.equal(menu.hidden, false);
        assert.equal(document.activeElement, items[items.length - 1]);
        const tabLastEv = new window.KeyboardEvent('keydown', {
          key: 'Tab',
          bubbles: true,
          cancelable: true,
        });
        items[items.length - 1].dispatchEvent(tabLastEv as unknown as Event);
        assert.equal(tabLastEv.defaultPrevented, true, 'Tab on last menu item must not wrap to searchInput');
        assert.equal(menu.hidden, true);
        assert.equal(hub.isOpen(), true);
        assert.equal(document.activeElement, tkTrigger);

        // Shift+Tab on first item also restores focus to trigger without leaving trigger
        tkTrigger.click();
        items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        const shiftTabEv = new window.KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        });
        items[0].dispatchEvent(shiftTabEv as unknown as Event);
        assert.equal(shiftTabEv.defaultPrevented, true);
        assert.equal(menu.hidden, true);
        assert.equal(document.activeElement, tkTrigger);

        // Click outside menu (inside modal) dismisses menu without closing modal
        tkTrigger.click();
        assert.equal(menu.hidden, false);
        hub.el.querySelector<HTMLElement>('.labs-hub-title')!.click();
        assert.equal(menu.hidden, true);
        assert.equal(hub.isOpen(), true);

        // Scroll on bodyEl dismisses menu
        tkTrigger.click();
        assert.equal(menu.hidden, false);
        bodyEl.dispatchEvent(new window.Event('scroll') as unknown as Event);
        assert.equal(menu.hidden, true);

        // Async backend status update while menu is focused must not drop focus to document.body
        tkTrigger.click();
        assert.equal(menu.hidden, false);
        const activeToolkitId = tkTrigger.dataset.toolkitId!;
        setCachedBackendsStatus({
          ok: true,
          python_version: '3.11.9',
          python_executable: '/usr/bin/python3',
          env_type: 'venv',
          env_name: 't',
          total_packages: 1,
          installed_packages: 1,
          modes: {},
          packages: [
            {
              id: activeToolkitId,
              toolkit_id: activeToolkitId,
              name: activeToolkitId,
              category: 'test',
              kind: 'python',
              import_name: activeToolkitId,
              pip_package: activeToolkitId,
              installed: true,
              version: '1.0',
              mode: 'auto',
              install_cmd: `pip install ${activeToolkitId}`,
            },
          ],
        } as unknown as Parameters<typeof setCachedBackendsStatus>[0]);
        assert.notEqual(document.activeElement, document.body, 'Grid refresh must not drop focus to document.body');
        assert.equal(
          (document.activeElement as HTMLElement | null)?.dataset.toolkitId,
          activeToolkitId,
          'Focus restores to matching rebuilt trigger',
        );

        // supportsPopout === false omits Pop Out menuitem
        const rebuiltTrigger = hub.el.querySelector<HTMLButtonElement>(
          '[data-slot="toolkits-grid"] [data-action="open-window-mode-menu"]',
        )!;
        rebuiltTrigger.dataset.supportsPopout = 'false';
        rebuiltTrigger.click();
        items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
        assert.equal(items.length, 1);
        assert.equal(items[0].dataset.action, 'float-toolkit');
      } finally {
        resetBackendsStatusCacheForTests();
        hub.destroy();
      }
    });
  });
});
