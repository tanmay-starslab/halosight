import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { TopHeader, type TopHeaderActions } from '../TopHeader';
import { installUnifiedTooltip, unifiedTooltip } from '../../lib/unifiedTooltip';
import {
  bindRovingTablist,
  installDelegatedRovingTablist,
  syncRovingTablistState,
} from '../../lib/rovingTablist';
import { SPLIT_RATIO_STORAGE_KEY, SplitPane } from '../SplitPane';
import { PopoutToolbar, WorkspaceBar } from '../WorkspaceBar';
import { settingsStore } from '../../state/settings';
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
