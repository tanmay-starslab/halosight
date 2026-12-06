import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { TopHeader, type TopHeaderActions } from '../TopHeader';
import { ScaleRail } from '../ScaleRail';
import { ensureFullCatalogLoaded } from '../../data/catalog';
import { installUnifiedTooltip, unifiedTooltip } from '../../lib/unifiedTooltip';
import {
  bindRovingTablist,
  installDelegatedRovingTablist,
  syncRovingTablistState,
} from '../../lib/rovingTablist';
import { SAVED_SUITE_FILTER } from '../../lib/objectFilter';
import { SPLIT_RATIO_STORAGE_KEY, SplitPane } from '../SplitPane';
import { PopoutToolbar, WorkspaceBar } from '../WorkspaceBar';
import { settingsStore } from '../../state/settings';
import { shortcutsStore } from '../../state/shortcutsStore';
import { store } from '../../state/store';
import { WORKSPACES, workspaceRouter, type WorkspaceId } from '../../state/workspaceRouter';

function makeHeaderActions(overrides: Partial<TopHeaderActions> = {}): TopHeaderActions {
  return {
    onRecenter: () => {},
    onExportCsv: () => {},
    onSavePng: () => {},
    onToggleHandsFree: () => {},
    ...overrides,
  };
}

describe('Shell DOM behavior (happy-dom)', () => {
  it('TopHeader toggles theme, switches Explorer/Research mode, and opens/dismisses menus with keyboard and click', async () => {
    await withDom(async ({ window, document }) => {
      const prevTheme = store.get().theme;
      const prevMode = store.get().uiMode;
      let settingsOpened = 0;

      const header = new TopHeader(
        makeHeaderActions({
          onOpenSettings: () => {
            settingsOpened += 1;
          },
        }),
      );
      document.body.appendChild(header.el);

      try {
        // 1. Segmented Explorer <-> Research toggle updates store and aria-pressed
        const expBtn = header.el.querySelector<HTMLButtonElement>('button[data-ui-mode-btn="explorer"]');
        const resBtn = header.el.querySelector<HTMLButtonElement>('button[data-ui-mode-btn="research"]');
        assert.ok(expBtn && resBtn, 'Expected Explorer and Research toggle buttons');

        expBtn.click();
        assert.equal(store.get().uiMode, 'explorer');
        assert.equal(expBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(resBtn.getAttribute('aria-pressed'), 'false');

        resBtn.click();
        assert.equal(store.get().uiMode, 'research');
        assert.equal(resBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(expBtn.getAttribute('aria-pressed'), 'false');

        // 2. View menu Theme toggle updates store theme & document data-theme
        const viewTrigger = header.el.querySelector<HTMLButtonElement>('button.menu-trigger[data-menu="view"]');
        const viewDropdown = header.el.querySelector<HTMLElement>('.menu-dropdown[data-dropdown="view"]');
        const themeMenuBtn = viewDropdown?.querySelector<HTMLButtonElement>('button[data-cmd="toggle-theme"]');
        assert.ok(viewTrigger && viewDropdown && themeMenuBtn, 'Expected View menu theme toggle item');
        const initialTheme = store.get().theme;
        viewTrigger.click();
        await new Promise((r) => setTimeout(r, 15));
        themeMenuBtn.click();
        assert.notEqual(store.get().theme, initialTheme);
        assert.equal(document.documentElement.getAttribute('data-theme'), store.get().theme);
        viewTrigger.click();
        await new Promise((r) => setTimeout(r, 15));
        themeMenuBtn.click();
        assert.equal(store.get().theme, initialTheme);

        // 3. Menu trigger opens dropdown, Escape dismisses it and restores focus
        const fileTrigger = header.el.querySelector<HTMLButtonElement>('button.menu-trigger[data-menu="file"]');
        const fileDropdown = header.el.querySelector<HTMLElement>('.menu-dropdown[data-dropdown="file"]');
        assert.ok(fileTrigger && fileDropdown);

        fileTrigger.click();
        // Wait a microtask for ensureMenuDropdownStyles promise
        await new Promise((r) => setTimeout(r, 15));
        assert.equal(fileTrigger.getAttribute('aria-expanded'), 'true');
        assert.equal(fileDropdown.classList.contains('open'), true);

        window.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
        );
        assert.equal(fileTrigger.getAttribute('aria-expanded'), 'false');
        assert.equal(fileDropdown.classList.contains('open'), false);
        assert.equal(document.activeElement, fileTrigger);

        // 4. Clicking Settings menu item dispatches action and closes menu
        fileTrigger.click();
        await new Promise((r) => setTimeout(r, 15));
        const settingsItem = fileDropdown.querySelector<HTMLButtonElement>('button[data-cmd="open-settings"]');
        assert.ok(settingsItem);
        settingsItem.click();
        assert.equal(settingsOpened, 1);
        assert.equal(fileDropdown.classList.contains('open'), false);
      } finally {
        header.destroy();
        store.patch({ theme: prevTheme });
        store.setUiMode(prevMode);
      }
    });
  });

  it('UnifiedTooltip promotes native title to data-cgs-title + aria-label and renders single tooltip on hover', async () => {
    await withDom(async ({ window, document }) => {
      const prevDelay = settingsStore.get().tooltipDelayMs;
      settingsStore.update({ tooltipDelayMs: 120 });
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('title', 'Open Settings');
      btn.getBoundingClientRect = () =>
        ({ left: 40, top: 40, right: 80, bottom: 72, width: 40, height: 32, x: 40, y: 40, toJSON: () => ({}) }) as DOMRect;
      document.body.appendChild(btn);

      installUnifiedTooltip();
      try {
        assert.equal(btn.hasAttribute('title'), false, 'Native title must be stripped');
        assert.equal(btn.getAttribute('data-cgs-title'), 'Open Settings');
        assert.equal(btn.getAttribute('aria-label'), 'Open Settings');

        btn.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 150));

        const tooltipEl = document.getElementById('cgs-unified-tooltip');
        assert.ok(tooltipEl, 'Tooltip element must be mounted');
        assert.equal(tooltipEl.getAttribute('role'), 'tooltip');
        assert.equal(tooltipEl.getAttribute('aria-hidden'), 'false');
        assert.match(tooltipEl.textContent ?? '', /Open Settings/);

        btn.dispatchEvent(new window.MouseEvent('pointerout', { bubbles: true }) as unknown as Event);
        await new Promise((r) => setTimeout(r, 180));
        assert.equal(tooltipEl.getAttribute('aria-hidden'), 'true');
      } finally {
        unifiedTooltip.dispose();
        settingsStore.update({ tooltipDelayMs: prevDelay });
      }
    });
  });

  it('bindRovingTablist handles ArrowRight/ArrowLeft/Home/End and skips disabled tabs in DOM', async () => {
    await withDom(({ window, document }) => {
      const tablist = document.createElement('div');
      tablist.setAttribute('role', 'tablist');
      tablist.innerHTML = `
        <button type="button" role="tab" aria-selected="true" tabindex="0" id="t1">One</button>
        <button type="button" role="tab" aria-selected="false" tabindex="-1" id="t2" disabled>Disabled</button>
        <button type="button" role="tab" aria-selected="false" tabindex="-1" id="t3">Three</button>
        <button type="button" role="tab" aria-selected="false" tabindex="-1" id="t4">Four</button>
      `;
      document.body.appendChild(tablist);
      const clicked: string[] = [];
      tablist.addEventListener('click', (e) => {
        const btn = (e.target as HTMLElement | null)?.closest('button');
        if (btn) clicked.push(btn.id);
      });

      const cleanup = bindRovingTablist(tablist);
      try {
        const t1 = document.getElementById('t1') as HTMLButtonElement;
        const t3 = document.getElementById('t3') as HTMLButtonElement;
        const t4 = document.getElementById('t4') as HTMLButtonElement;

        t1.focus();
        t1.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, t3, 'ArrowRight must skip disabled tab t2 and focus t3');
        assert.equal(t3.getAttribute('aria-selected'), 'true');
        assert.equal(t3.tabIndex, 0);
        assert.equal(t1.tabIndex, -1);

        t3.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, t4);

        t4.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, t1);

        assert.deepEqual(clicked, ['t3', 't4', 't1']);
      } finally {
        cleanup();
      }
    });
  });

  it('ScaleRail preserves focus across scale switches, favorite toggles, filter reset, and shortcut hydration', async () => {
    await ensureFullCatalogLoaded();
    await withDom(async ({ window, document }) => {
      const prevState = store.get();
      const prevWs = workspaceRouter.getActive();
      workspaceRouter.setActive('cgm', { updateUrl: false });
      store.patch({
        activeScale: 'CGM',
        railCollapsed: false,
        suiteFilter: 'ALL',
        searchQuery: '',
        sortBy: 'default',
      });
      localStorage.clear();
      shortcutsStore.resetDefaults();

      const rail = new ScaleRail({});
      document.body.appendChild(rail.el);

      try {
        // 1. Focus on .rail-scale-pill[data-scale="ISM"] survives scale switch rebuild
        const ismPill = rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="ISM"]')!;
        assert.ok(ismPill);
        ismPill.focus();
        assert.equal(document.activeElement, ismPill);
        ismPill.click();
        assert.equal(store.get().activeScale, 'ISM');
        const ismPillAfter = rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="ISM"]')!;
        assert.equal(document.activeElement, ismPillAfter, 'Focus must stay on ISM scale pill after rebuild');
        assert.equal(ismPillAfter.getAttribute('aria-pressed'), 'true');

        // Return to CGM
        const cgmPill = rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="CGM"]')!;
        cgmPill.focus();
        cgmPill.click();
        assert.equal(store.get().activeScale, 'CGM');
        assert.equal(
          document.activeElement,
          rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="CGM"]'),
        );

        // 2. Focus on [data-action="toggle-active-fav"] survives active card rebuild + updates Saved count & StorageEvent
        const favBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')!;
        assert.ok(favBtn);
        favBtn.focus();
        favBtn.click();
        const favBtnAfter = rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')!;
        assert.equal(document.activeElement, favBtnAfter, 'Focus must stay on active-card favorite button');
        assert.equal(favBtnAfter.getAttribute('aria-pressed'), 'true');
        assert.match(rail.el.querySelector('[data-favorites-toggle]')?.textContent ?? '', /Saved \(1\)/);

        // StorageEvent sync preserves focus on active-card favorite button
        window.dispatchEvent(
          new window.StorageEvent('storage', { key: 'cgs_favorites_v1' }),
        );
        assert.equal(
          document.activeElement,
          rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]'),
        );

        // 3. Activating focused resetFiltersBtn shifts focus to searchInput instead of document.body
        const searchInput = rail.el.querySelector<HTMLInputElement>('[data-slot="object-search"]')!;
        const resetBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!;
        assert.equal(resetBtn.hidden, true);
        store.patch({ searchQuery: 'TNG50' });
        assert.equal(resetBtn.hidden, false);
        resetBtn.focus();
        assert.equal(document.activeElement, resetBtn);
        resetBtn.click();
        assert.equal(resetBtn.hidden, true);
        assert.equal(document.activeElement, searchInput, 'Focus must move to searchInput when Reset hides');

        // 4. Focus on .rail-shortcut-btn survives async icon hydration and shortcutsStore updates
        const firstShortcut = rail.el.querySelector<HTMLButtonElement>('.rail-shortcut-btn')!;
        const shortcutId = firstShortcut.dataset.shortcut!;
        assert.ok(shortcutId);
        firstShortcut.focus();
        assert.equal(document.activeElement, firstShortcut);
        // Wait past the 200ms icon hydration timer + dynamic import resolution
        await new Promise((r) => setTimeout(r, 260));
        const hydratedShortcut = rail.el.querySelector<HTMLButtonElement>(
          `.rail-shortcut-btn[data-shortcut="${shortcutId}"]`,
        )!;
        assert.equal(
          document.activeElement,
          hydratedShortcut,
          'Focus must stay on .rail-shortcut-btn after async glass-icon hydration',
        );
      } finally {
        rail.destroy();
        localStorage.clear();
        shortcutsStore.resetDefaults();
        store.selectObject(prevState.activeObject);
        store.patch({
          activeScale: prevState.activeScale,
          railCollapsed: prevState.railCollapsed,
          suiteFilter: prevState.suiteFilter,
          searchQuery: prevState.searchQuery,
          sortBy: prevState.sortBy,
        });
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });

  it('ScaleRail resets hidden sortBy/massBand across scale & SAVED switches, debounces search preserving active card identity, and supports Browse keyboard + a11y', async () => {
    await ensureFullCatalogLoaded();
    await withDom(async ({ window, document }) => {
      const prevState = store.get();
      const prevWs = workspaceRouter.getActive();
      const selectedWorkspaces: WorkspaceId[] = [];
      let focusLayersCalls = 0;

      workspaceRouter.setActive('cgm', { updateUrl: false });
      store.patch({
        activeScale: 'CGM',
        railCollapsed: false,
        suiteFilter: 'ALL',
        searchQuery: '',
        sortBy: 'default',
      });
      localStorage.clear();

      const rail = new ScaleRail({
        onSelectWorkspace: (ws) => {
          selectedWorkspaces.push(ws);
          workspaceRouter.setActive(ws, { updateUrl: false });
        },
        onFocusLayers: () => {
          focusLayersCalls += 1;
        },
      });
      document.body.appendChild(rail.el);

      try {
        const sortSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="sort-select"]')!;
        const massSelect = rail.el.querySelector<HTMLSelectElement>('[data-slot="mass-select"]')!;
        const searchInput = rail.el.querySelector<HTMLInputElement>('[data-slot="object-search"]')!;
        const savedBtn = rail.el.querySelector<HTMLButtonElement>('[data-favorites-toggle]')!;
        const browseBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-browse"]')!;
        const listbox = rail.el.querySelector<HTMLElement>('[data-slot="object-list"]')!;
        const countEl = rail.el.querySelector<HTMLElement>('[data-slot="object-count"]')!;

        // 1. CGM (mass-desc) -> ISM -> CGM must reset store.sortBy to 'default'
        sortSelect.value = 'mass-desc';
        sortSelect.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(store.get().sortBy, 'mass-desc');

        rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="ISM"]')!.click();
        assert.equal(store.get().activeScale, 'ISM');
        assert.equal(store.get().sortBy, 'default');

        rail.el.querySelector<HTMLButtonElement>('.rail-scale-pill[data-scale="CGM"]')!.click();
        assert.equal(store.get().activeScale, 'CGM');
        assert.equal(store.get().sortBy, 'default');
        assert.equal(sortSelect.value, 'default');

        // 2. CGM (massBand='mid') -> SAVED -> CGM must clear massBand to 'ALL'
        rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')!.click();
        massSelect.value = 'mid';
        massSelect.dispatchEvent(new Event('change', { bubbles: true }));
        assert.equal(massSelect.value, 'mid');

        savedBtn.click();
        assert.equal(store.get().suiteFilter, SAVED_SUITE_FILTER);
        assert.equal(massSelect.value, 'ALL');

        savedBtn.click();
        assert.equal(store.get().suiteFilter, 'ALL');
        assert.equal(massSelect.value, 'ALL', 'Exiting SAVED must not silently re-apply stale massBand');

        // 3. Debounced search preserves activeCardEl DOM identity and supports two-stage Escape
        const activeFavBefore = rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]')!;
        searchInput.focus();
        searchInput.value = 'FIRE';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput.value = 'FIRE-2';
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        // Synchronous keystrokes are debounced before patching store
        assert.equal(store.get().searchQuery, '');
        await new Promise((r) => setTimeout(r, 110));
        assert.equal(store.get().searchQuery, 'FIRE-2');
        assert.match(countEl.textContent ?? '', /\/ 507/);
        assert.equal(
          rail.el.querySelector<HTMLButtonElement>('[data-action="toggle-active-fav"]'),
          activeFavBefore,
          'activeCardEl DOM node identity must stay intact during search filtering',
        );

        // 1st Esc clears search keeping focus; 2nd Esc blurs
        searchInput.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(searchInput.value, '');
        assert.equal(store.get().searchQuery, '');
        assert.equal(document.activeElement, searchInput);

        searchInput.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.notEqual(document.activeElement, searchInput);

        // Empty search results + Reset button
        store.patch({ searchQuery: 'zzznonexistentobject999' });
        assert.match(countEl.textContent ?? '', /^0 \/ 507$/);
        rail.el.querySelector<HTMLButtonElement>('[data-action="reset-filters"]')!.click();
        assert.equal(store.get().searchQuery, '');

        // 4. Browse listbox: clean option aria-label, aria-hidden star button, F key favorite, Arrow/Home/End/Enter nav
        browseBtn.click();
        assert.equal(listbox.hidden, false);
        const options = Array.from(listbox.querySelectorAll<HTMLElement>('[role="option"]'));
        assert.ok(options.length > 5);
        const firstOpt = options[0];
        const firstLabel = firstOpt.getAttribute('aria-label') ?? '';
        assert.ok(firstLabel.length > 0, 'Browse option must have an explicit aria-label');
        assert.equal(
          firstLabel.includes('Save') || firstLabel.includes('Remove'),
          false,
          'Browse option aria-label must not flatten star button text',
        );
        const rowFavBtn = firstOpt.querySelector<HTMLButtonElement>('[data-action="toggle-fav"]')!;
        assert.equal(rowFavBtn.getAttribute('aria-hidden'), 'true');
        assert.equal(rowFavBtn.tabIndex, -1);

        firstOpt.focus();
        firstOpt.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const secondId = options[1].dataset.objectId!;
        assert.equal(store.get().activeObject.id, secondId);
        assert.equal(document.activeElement?.getAttribute('data-object-id'), secondId);

        // Press 'f' to bookmark focused option without losing focus
        const wasFavBefore = localStorage.getItem('cgs_favorites_v1')?.includes(secondId) ?? false;
        (document.activeElement as HTMLElement).dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'f', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const isFavAfter = localStorage.getItem('cgs_favorites_v1')?.includes(secondId) ?? false;
        assert.notEqual(isFavAfter, wasFavBefore);
        assert.equal(document.activeElement?.getAttribute('data-object-id'), secondId);

        (document.activeElement as HTMLElement).dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const lastId = options[options.length - 1].dataset.objectId!;
        assert.equal(store.get().activeObject.id, lastId);

        (document.activeElement as HTMLElement).dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(store.get().activeObject.id, options[0].dataset.objectId);

        // 5. Activity bar synchronization across render3d, layers, shortcuts, and workspace switches (fits/spectra/studio)
        const render3dBtn = rail.el.querySelector<HTMLButtonElement>('[data-activity="render3d"]')!;
        const layersBtn = rail.el.querySelector<HTMLButtonElement>('[data-activity="layers"]')!;
        const shortcutsBtn = rail.el.querySelector<HTMLButtonElement>('[data-activity="shortcuts"]')!;
        const exploreBtn = rail.el.querySelector<HTMLButtonElement>('[data-activity="explore"]')!;
        const docsUtilBtn = rail.el.querySelector<HTMLButtonElement>('[data-rail-util="open-docs"]')!;
        assert.equal(docsUtilBtn.dataset.tipPlacement, 'right');

        render3dBtn.click();
        assert.equal(store.get().railCollapsed, true);
        assert.equal(render3dBtn.getAttribute('aria-pressed'), 'true');
        assert.equal(exploreBtn.getAttribute('aria-pressed'), 'false');

        // Switching to fits or spectra must clear render3d / layers / shortcuts aria-pressed
        workspaceRouter.setActive('fits', { updateUrl: false });
        assert.equal(render3dBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(layersBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(shortcutsBtn.getAttribute('aria-pressed'), 'false');

        exploreBtn.click();
        assert.equal(store.get().railCollapsed, false);
        assert.ok(selectedWorkspaces.includes('cgm'));
        assert.equal(exploreBtn.getAttribute('aria-pressed'), 'true');

        layersBtn.click();
        assert.equal(focusLayersCalls, 1);
        assert.equal(layersBtn.getAttribute('aria-pressed'), 'true');

        workspaceRouter.setActive('spectra', { updateUrl: false });
        assert.equal(layersBtn.getAttribute('aria-pressed'), 'false');
        assert.equal(exploreBtn.getAttribute('aria-pressed'), 'true');

        shortcutsBtn.click();
        assert.equal(shortcutsBtn.getAttribute('aria-pressed'), 'true');
        workspaceRouter.setActive('studio', { updateUrl: false });
        assert.equal(shortcutsBtn.getAttribute('aria-pressed'), 'false');

        // 6. Shortcut customizer search, pin toggle, and two-stage Escape
        const customizeBtn = rail.el.querySelector<HTMLButtonElement>('[data-action="customize-shortcuts"]')!;
        const customizerEl = rail.el.querySelector<HTMLElement>('[data-slot="shortcuts-customizer"]')!;
        const shortcutsSearch = rail.el.querySelector<HTMLInputElement>('[data-slot="shortcuts-search"]')!;
        customizeBtn.click();
        assert.equal(customizerEl.hidden, false);
        assert.equal(customizeBtn.getAttribute('aria-expanded'), 'true');
        await new Promise((r) => setTimeout(r, 30));

        shortcutsSearch.value = 'Voigt';
        shortcutsSearch.dispatchEvent(new Event('input', { bubbles: true }));
        const pickBtns = rail.el.querySelectorAll<HTMLButtonElement>('[data-pin-lab]');
        assert.ok(pickBtns.length >= 1 && pickBtns.length < 10);
        const firstPick = pickBtns[0];
        const wasPinned = firstPick.getAttribute('aria-checked');
        firstPick.click();
        const updatedPick = rail.el.querySelector<HTMLButtonElement>(
          `[data-pin-lab="${firstPick.dataset.pinLab}"]`,
        )!;
        assert.notEqual(updatedPick.getAttribute('aria-checked'), wasPinned);

        shortcutsSearch.focus();
        shortcutsSearch.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(shortcutsSearch.value, '');
        shortcutsSearch.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(customizerEl.hidden, true);
        assert.equal(document.activeElement, customizeBtn);
      } finally {
        rail.destroy();
        localStorage.clear();
        shortcutsStore.resetDefaults();
        store.selectObject(prevState.activeObject);
        store.patch({
          activeScale: prevState.activeScale,
          railCollapsed: prevState.railCollapsed,
          suiteFilter: prevState.suiteFilter,
          searchQuery: prevState.searchQuery,
          sortBy: prevState.sortBy,
        });
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });

  it('R17: rovingTablist ignores hidden, CSS-hidden, aria-hidden, disabled, and aria-disabled tabs and never leaves tabindex="0" on tabs[0] when unavailable', async () => {
    await withDom(({ window, document }) => {
      const tablist = document.createElement('div');
      tablist.setAttribute('role', 'tablist');
      tablist.innerHTML = `
        <button type="button" role="tab" id="t0" hidden>HiddenAttr</button>
        <button type="button" role="tab" id="t1" style="display: none">CssHidden</button>
        <button type="button" role="tab" id="t2" aria-hidden="true">AriaHidden</button>
        <button type="button" role="tab" id="t3" aria-disabled="true">AriaDisabled</button>
        <button type="button" role="tab" id="t4">VisibleOne</button>
        <button type="button" role="tab" id="t5" class="hidden">ClassHidden</button>
        <button type="button" role="tab" id="t6">VisibleTwo</button>
      `;
      document.body.appendChild(tablist);
      const t0 = document.getElementById('t0') as HTMLButtonElement;
      const t1 = document.getElementById('t1') as HTMLButtonElement;
      const t2 = document.getElementById('t2') as HTMLButtonElement;
      const t3 = document.getElementById('t3') as HTMLButtonElement;
      const t4 = document.getElementById('t4') as HTMLButtonElement;
      const t5 = document.getElementById('t5') as HTMLButtonElement;
      const t6 = document.getElementById('t6') as HTMLButtonElement;
      const allTabs = [t0, t1, t2, t3, t4, t5, t6];

      // Even if isSelected returns true for hidden tabs[0], tabindex="0" must land on first available visible tab t4
      syncRovingTablistState(allTabs, (tab) => tab === t0);
      assert.equal(t0.tabIndex, -1);
      assert.equal(t0.getAttribute('tabindex'), '-1');
      assert.equal(t0.getAttribute('aria-selected'), 'false');
      assert.equal(t4.tabIndex, 0);
      assert.equal(t4.getAttribute('tabindex'), '0');

      // Delegated roving tablist skips all hidden/disabled tabs and fixes stale tabindex="0" on hidden tabs on focusin
      t0.tabIndex = 0;
      t0.setAttribute('tabindex', '0');
      t4.tabIndex = -1;
      t4.setAttribute('tabindex', '-1');
      t6.setAttribute('aria-selected', 'true');

      const cleanupDelegated = installDelegatedRovingTablist(document);
      try {
        t4.focus();
        t4.dispatchEvent(new window.FocusEvent('focusin', { bubbles: true }) as unknown as Event);
        assert.equal(t0.getAttribute('tabindex'), '-1', 'Hidden tabs[0] must lose stale tabindex="0"');
        assert.equal(t6.getAttribute('tabindex'), '0', 'Selected visible tab t6 must receive tabindex="0"');

        // ArrowRight from t4 skips t5 (.hidden) and lands on t6
        t4.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, t6);
        assert.equal(t6.getAttribute('aria-selected'), 'true');

        // Home lands on t4 (first available), skipping t0..t3
        t6.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, t4);

        // End lands on t6 (last available)
        t4.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(document.activeElement, t6);
      } finally {
        cleanupDelegated();
      }
    });
  });

  it('R17: WorkspaceBar and PopoutToolbar mount in happy-dom and synchronize tabs, keyboard nav, peers, and return action', async () => {
    await withDom(({ window, document }) => {
      const prevWs = workspaceRouter.getActive();
      const selected: WorkspaceId[] = [];
      const popped: WorkspaceId[] = [];
      let returned = 0;

      const bar = new WorkspaceBar({
        onSelectWorkspace: (ws) => {
          selected.push(ws);
          workspaceRouter.setActive(ws, { updateUrl: false });
        },
        onPopOutWorkspace: (ws) => popped.push(ws),
      });
      const popout = new PopoutToolbar({
        onReturnToMain: () => {
          returned += 1;
        },
      });
      document.body.append(bar.el, popout.el);

      try {
        const tabs = Array.from(bar.el.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        assert.equal(tabs.length, WORKSPACES.length);
        for (const ws of WORKSPACES) {
          const btn = bar.el.querySelector<HTMLButtonElement>(`#cgs-ws-tab-${ws.id}`);
          assert.ok(btn, `Expected tab #cgs-ws-tab-${ws.id}`);
          assert.equal(btn.getAttribute('aria-controls'), `cgs-ws-panel-${ws.id}`);
        }

        const fitsBtn = bar.el.querySelector<HTMLButtonElement>('#cgs-ws-tab-fits')!;
        fitsBtn.click();
        assert.deepEqual(selected, ['fits']);
        assert.equal(fitsBtn.getAttribute('aria-selected'), 'true');
        assert.equal(fitsBtn.tabIndex, 0);
        assert.equal(popout.el.querySelector('[data-slot="popout-ws-label"]')?.textContent, '2D Maps');

        // Keyboard ArrowRight from fits -> spectra
        fitsBtn.focus();
        fitsBtn.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        const spectraBtn = bar.el.querySelector<HTMLButtonElement>('#cgs-ws-tab-spectra')!;
        assert.equal(document.activeElement, spectraBtn);
        assert.deepEqual(selected, ['fits', 'spectra']);
        assert.equal(popout.el.querySelector('[data-slot="popout-ws-label"]')?.textContent, 'Spectra');

        // Popout button and return button
        bar.el.querySelector<HTMLButtonElement>('[data-action="popout-workspace"]')?.click();
        assert.deepEqual(popped, ['spectra']);

        popout.el.querySelector<HTMLButtonElement>('[data-action="return-main-window"]')?.click();
        assert.equal(returned, 1);

        // Theme toggle on PopoutToolbar
        const prevTheme = store.get().theme;
        popout.el.querySelector<HTMLButtonElement>('[data-action="popout-toggle-theme"]')?.click();
        assert.notEqual(store.get().theme, prevTheme);
        store.patch({ theme: prevTheme });
      } finally {
        bar.destroy();
        popout.destroy();
        workspaceRouter.setActive(prevWs, { updateUrl: false });
      }
    });
  });

  it('R17: SplitPane supports keyboard resize (horizontal & vertical), StorageEvent cross-tab sync, and ARIA tabpanel transitions', async () => {
    await withDom(({ window, document }) => {
      const prevLayout = store.get().layoutMode;
      const prevSwap = store.get().swapPanes;
      const prevWs = workspaceRouter.getActive();
      const prevStoredRatio = window.localStorage.getItem(SPLIT_RATIO_STORAGE_KEY);

      workspaceRouter.setActive('cgm', { updateUrl: false });
      store.patch({ layoutMode: 'split', swapPanes: false });

      const left = document.createElement('div');
      const right = document.createElement('div');
      let resizeCount = 0;
      const split = new SplitPane(left, right, () => {
        resizeCount += 1;
      });
      document.body.appendChild(split.el);

      try {
        split.setRatio(0.42, true);
        const divider = split.el.querySelector<HTMLElement>('.split-divider')!;
        const leftPane = split.el.querySelector<HTMLElement>('#cgs-ws-panel-cgm')!;
        const rightPane = split.el.querySelector<HTMLElement>('#cgs-ws-panel-spectra')!;

        assert.equal(divider.getAttribute('aria-orientation'), 'vertical');
        assert.equal(divider.getAttribute('aria-valuenow'), '42');
        assert.equal(rightPane.getAttribute('role'), 'region');

        // Horizontal keyboard resize
        divider.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(Math.round(split.getRatio() * 100), 44);
        assert.equal(divider.getAttribute('aria-valuenow'), '44');

        // Home resets to default 42%
        divider.dispatchEvent(
          new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }) as unknown as Event,
        );
        assert.equal(Math.round(split.getRatio() * 100), 42);

        // Vertical stack mode (<= 820px) switches orientation & ArrowDown/ArrowUp keys
        const origGetComputedStyle = window.getComputedStyle;
        window.getComputedStyle = ((el: Parameters<typeof window.getComputedStyle>[0]) => {
          if (el === (split.el as unknown)) {
            return { flexDirection: 'column' } as ReturnType<typeof window.getComputedStyle>;
          }
          return origGetComputedStyle.call(window, el);
        }) as typeof window.getComputedStyle;
        try {
          window.dispatchEvent(new window.Event('resize'));
          assert.equal(divider.getAttribute('aria-orientation'), 'horizontal');
          divider.dispatchEvent(
            new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }) as unknown as Event,
          );
          assert.equal(Math.round(split.getRatio() * 100), 44);
        } finally {
          window.getComputedStyle = origGetComputedStyle;
        }

        // StorageEvent cross-tab sync
        window.localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, '0.6000');
        window.dispatchEvent(
          new window.StorageEvent('storage', {
            key: SPLIT_RATIO_STORAGE_KEY,
            newValue: '0.6000',
          }),
        );
        assert.equal(Math.round(split.getRatio() * 100), 60);
        assert.equal(divider.getAttribute('aria-valuenow'), '60');

        // Layout transitions update ARIA tabpanel visibility cleanly
        store.patch({ layoutMode: '3d' });
        assert.equal(rightPane.getAttribute('aria-hidden'), 'true');
        assert.equal(leftPane.getAttribute('aria-hidden'), null);

        workspaceRouter.setActive('spectra', { updateUrl: false });
        assert.equal(leftPane.getAttribute('aria-hidden'), 'true');
        assert.equal(rightPane.getAttribute('role'), 'tabpanel');
        assert.equal(rightPane.getAttribute('aria-hidden'), null);
        assert.ok(resizeCount > 0);
      } finally {
        split.destroy();
        if (prevStoredRatio === null) {
          window.localStorage.removeItem(SPLIT_RATIO_STORAGE_KEY);
        } else {
          window.localStorage.setItem(SPLIT_RATIO_STORAGE_KEY, prevStoredRatio);
        }
        workspaceRouter.setActive(prevWs, { updateUrl: false });
        store.patch({ layoutMode: prevLayout, swapPanes: prevSwap });
      }
    });
  });
});
