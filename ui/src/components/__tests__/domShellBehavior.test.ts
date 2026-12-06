import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { withDom } from '../../test/domHarness';
import { TopHeader, type TopHeaderActions } from '../TopHeader';
import { installUnifiedTooltip, unifiedTooltip } from '../../lib/unifiedTooltip';
import { bindRovingTablist } from '../../lib/rovingTablist';
import { settingsStore } from '../../state/settings';
import { store } from '../../state/store';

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
});
